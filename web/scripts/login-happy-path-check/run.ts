import fs from "fs";
import path from "path";
import {
  Approver,
  ApproverRegion,
  CheckTarget,
  CheckType,
  DEFAULT_APPROVER_NAME,
  DEFAULT_DENY_NOTE,
  DEFAULT_TEST_EMAIL,
  HttpCall,
  PendingRequest,
  SIGN_IN_APPROVER_ERROR,
  assertDailyCallsAreReadOnly,
  assertFullCheckAdminCredentials,
  assertFullCheckHostAllowed,
  assertSafeToDeny,
  assertSignInPageHealthy,
  assertSiteHappyPathCheckEnabled,
  assertTestEmailNotWhitelisted,
  classifyLoginLinkResponse,
  findMichaelApprover,
  loadSiteHappyPathDefaults,
  pendingHasRequest,
  resolveEffectiveTarget,
  selectTestPendingRequests,
} from "./safety";
import type { SignInUiOptions, SignInUiResult } from "./signInUi";

export type SignInUiFn = (options: SignInUiOptions) => Promise<SignInUiResult>;

export interface CheckConfig {
  checkType: CheckType;
  target: CheckTarget;
  baseUrl: string;
  testEmail: string;
  requesterName: string;
  denyNote: string;
  expectedApproverName: string;
  expectedApproverEmail?: string;
  siteId: string;
  whitelistPath: string;
  adminEmail?: string;
  adminPassword?: string;
  githubActions?: string;
  githubEventName?: string;
  productionHosts: string[];
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

export class LoginHappyPathCheck {
  readonly calls: HttpCall[] = [];
  private authToken: string | null = null;
  private submittedRequestId: string | null = null;
  private readonly fetchImpl: FetchLike;
  private readonly signInUi: SignInUiFn;

  constructor(
    private readonly config: CheckConfig,
    fetchImpl: FetchLike = fetch,
    signInUi?: SignInUiFn
  ) {
    this.fetchImpl = fetchImpl;
    this.signInUi =
      signInUi ??
      (async (options) => {
        const { verifySignInUi } = await import("./signInUi");
        return verifySignInUi(options);
      });
  }

  async run(): Promise<void> {
    assertFullCheckHostAllowed(
      this.config.checkType,
      this.config.baseUrl,
      this.config.githubActions,
      this.config.githubEventName
    );
    resolveEffectiveTarget(this.config.target, this.config.baseUrl, this.config.productionHosts);
    this.assertWhitelist();

    if (this.config.checkType === "daily") {
      await this.runDaily();
      return;
    }
    assertFullCheckAdminCredentials(this.config.adminEmail, this.config.adminPassword);
    await this.runFull();
  }

  private assertWhitelist(): void {
    const whitelistRaw = fs.readFileSync(this.config.whitelistPath, "utf8");
    const whitelist = JSON.parse(whitelistRaw) as unknown;
    if (!Array.isArray(whitelist) || !whitelist.every((item) => typeof item === "string")) {
      throw new Error(`Whitelist file is invalid: ${this.config.whitelistPath}`);
    }
    assertTestEmailNotWhitelisted(this.config.testEmail, whitelist);
  }

  private async runDaily(): Promise<void> {
    const michael = await this.loadApproversLoggedOut();
    assertDailyCallsAreReadOnly(this.calls);
    console.log(`Daily check passed. Admin list includes ${michael.name}.`);
  }

  private async runFull(): Promise<void> {
    try {
      await this.loadSignInPage();
      const uiState = await this.signInUi({
        baseUrl: this.config.baseUrl,
        testEmail: this.config.testEmail,
      });
      const loginState = await this.enterTestEmail();
      const michael = await this.loadApproversLoggedOut();
      if (uiState.outcome === "request-pending" || loginState === "request-pending") {
        await this.clearLeftoverTestRequest();
      }
      await this.submitAccessRequest(michael);
      await this.confirmPendingThenDeny();
      console.log("Full check passed. Test request is no longer pending.");
    } catch (error) {
      await this.bestEffortCleanup();
      throw error;
    }
  }

  private async loadSignInPage(): Promise<void> {
    const response = await this.request("GET", "/login");
    const html = await response.text();
    assertSignInPageHealthy(html, response.status);
  }

  private async enterTestEmail(): Promise<"request-approval" | "request-pending"> {
    const checkRes = await this.request("POST", "/api/auth/checkAuthMethod", {
      json: { email: this.config.testEmail },
    });
    if (!checkRes.ok) {
      throw new Error(`Auth method check failed with HTTP ${checkRes.status}.`);
    }
    const checkData = (await checkRes.json()) as { hasPassword?: boolean };
    if (checkData.hasPassword) {
      throw new Error("Test email is a known user with a password. The check needs an unused address.");
    }

    const loginRes = await this.request("POST", "/api/auth/requestLoginLink", {
      json: { email: this.config.testEmail },
    });
    if (!loginRes.ok) {
      throw new Error(`Login link request failed with HTTP ${loginRes.status}.`);
    }
    const loginData = (await loginRes.json()) as {
      next?: string;
      message?: string;
      isWhitelisted?: boolean;
    };
    return classifyLoginLinkResponse(loginData);
  }

  private async loadApproversLoggedOut(): Promise<Approver> {
    const previousToken = this.authToken;
    this.authToken = null;
    try {
      const response = await this.request("GET", "/api/admin/approvers");
      if (!response.ok) {
        throw new Error(`Admin approver list failed with HTTP ${response.status}. ${SIGN_IN_APPROVER_ERROR}.`);
      }
      const data = (await response.json()) as { regions?: ApproverRegion[]; error?: string };
      if (!data.regions) {
        throw new Error(data.error || SIGN_IN_APPROVER_ERROR);
      }
      return findMichaelApprover(data.regions, this.config.expectedApproverName, this.config.expectedApproverEmail);
    } finally {
      this.authToken = previousToken;
    }
  }

  private async submitAccessRequest(admin: Approver): Promise<void> {
    const response = await this.request("POST", "/api/admin/requestApproval", {
      json: {
        requesterEmail: this.config.testEmail,
        requesterName: this.config.requesterName,
        adminEmail: admin.email,
        adminName: admin.name,
        adminLocation: admin.location || "Unknown",
        knowsAdmin: true,
      },
    });
    const data = (await response.json()) as {
      requestId?: string;
      message?: string;
      error?: string;
      isReminder?: boolean;
    };
    if (!response.ok) {
      throw new Error(data.error || `Access request submit failed with HTTP ${response.status}.`);
    }
    if (!data.requestId) {
      throw new Error("Access request submit did not return a request ID.");
    }
    this.submittedRequestId = data.requestId;
  }

  private async confirmPendingThenDeny(): Promise<void> {
    const requestId = this.submittedRequestId;
    if (!requestId) {
      throw new Error("No submitted request ID. Skip deny.");
    }
    await this.loginAdmin();
    const pending = await this.listPending();
    const match = pending.find((request) => request.requestId === requestId);
    if (!match) {
      throw new Error("Submitted request is not in the pending list.");
    }
    assertSafeToDeny(match, this.config.testEmail, this.config.requesterName);
    await this.denyRequest(match);
    const remaining = await this.listPending();
    if (pendingHasRequest(remaining, requestId)) {
      throw new Error("Test request is still pending after Deny.");
    }
  }

  private async clearLeftoverTestRequest(): Promise<void> {
    await this.loginAdmin();
    const pending = await this.listPending();
    const { safe, blocked } = selectTestPendingRequests(pending, this.config.testEmail, this.config.requesterName);
    if (blocked.length > 0) {
      throw new Error(
        "A pending request exists for the test email, but the name is not the automated-test name. Refuse deny."
      );
    }
    if (safe.length === 0) {
      throw new Error(
        "Sign-in reported a pending request for the test email, but the pending list has no matching test request."
      );
    }
    for (const request of safe) {
      assertSafeToDeny(request, this.config.testEmail, this.config.requesterName);
      await this.denyRequest(request);
    }
  }

  private async bestEffortCleanup(): Promise<void> {
    try {
      if (!this.authToken) {
        if (!this.config.adminEmail || !this.config.adminPassword) {
          return;
        }
        await this.loginAdmin();
      }
      const pending = await this.listPending();
      const { safe } = selectTestPendingRequests(pending, this.config.testEmail, this.config.requesterName);
      const targets = this.submittedRequestId
        ? safe.filter((request) => request.requestId === this.submittedRequestId)
        : safe;
      for (const request of targets) {
        assertSafeToDeny(request, this.config.testEmail, this.config.requesterName);
        await this.denyRequest(request);
        console.log(`Cleanup denied leftover test request ${request.requestId}.`);
      }
    } catch (cleanupError) {
      const message = cleanupError instanceof Error ? cleanupError.message : "unknown cleanup error";
      console.error(`Cleanup after failure did not finish: ${message}`);
    }
  }

  private async loginAdmin(): Promise<void> {
    if (this.authToken) {
      return;
    }
    if (!this.config.adminEmail || !this.config.adminPassword) {
      throw new Error("Admin login needs LOGIN_CHECK_ADMIN_EMAIL and LOGIN_CHECK_ADMIN_PASSWORD.");
    }
    const response = await this.request("POST", "/api/auth/loginWithPassword", {
      json: {
        email: this.config.adminEmail,
        password: this.config.adminPassword,
      },
    });
    if (!response.ok) {
      throw new Error(`Admin login failed with HTTP ${response.status}.`);
    }
    const token = readAuthToken(response);
    if (!token) {
      throw new Error("Admin login did not return an authToken cookie.");
    }
    this.authToken = token;
  }

  private async listPending(): Promise<PendingRequest[]> {
    const response = await this.request("GET", "/api/admin/pendingRequests?status=pending&limit=100");
    if (!response.ok) {
      throw new Error(`Pending request list failed with HTTP ${response.status}.`);
    }
    const data = (await response.json()) as { requests?: PendingRequest[]; error?: string };
    if (!Array.isArray(data.requests)) {
      throw new Error(data.error || "Pending request list did not return requests.");
    }
    return data.requests;
  }

  private async denyRequest(request: PendingRequest): Promise<void> {
    assertSafeToDeny(request, this.config.testEmail, this.config.requesterName);
    const response = await this.request("POST", "/api/admin/pendingRequests", {
      json: {
        requestId: request.requestId,
        action: "deny",
        privateNote: this.config.denyNote,
      },
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || `Deny failed with HTTP ${response.status}.`);
    }
  }

  private async request(method: string, pathname: string, options: { json?: unknown } = {}): Promise<Response> {
    const url = new URL(pathname, this.config.baseUrl).toString();
    this.calls.push({ method, url });
    const headers: Record<string, string> = {
      Accept: "application/json, text/html;q=0.9,*/*;q=0.8",
    };
    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      headers.Referer = new URL("/login", this.config.baseUrl).toString();
    }
    if (this.authToken) {
      headers.Cookie = `authToken=${this.authToken}`;
      headers.Authorization = `Bearer ${this.authToken}`;
    }
    return this.fetchImpl(url, {
      method,
      headers,
      body: options.json !== undefined ? JSON.stringify(options.json) : undefined,
      redirect: "follow",
    });
  }
}

export function readAuthToken(response: Response): string | null {
  const headersWithSetCookie = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof headersWithSetCookie.getSetCookie === "function"
      ? headersWithSetCookie.getSetCookie()
      : [response.headers.get("set-cookie")].filter((value): value is string => Boolean(value));
  for (const header of setCookies) {
    const match = header.match(/(?:^|,\s*)authToken=([^;]+)/i);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

export function resolveWhitelistPath(siteId: string, explicitPath?: string): string {
  if (explicitPath) {
    return explicitPath;
  }
  const candidates = [
    path.resolve(process.cwd(), "web", "site-config", `${siteId}-whitelist.json`),
    path.resolve(process.cwd(), "site-config", `${siteId}-whitelist.json`),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(`Domain whitelist file was not found for site ${siteId}.`);
  }
  return found;
}

export function configFromEnv(args: {
  checkType: CheckType;
  target: CheckTarget;
  baseUrl?: string;
  siteId: string;
  env?: NodeJS.ProcessEnv;
}): CheckConfig {
  const env = args.env ?? process.env;
  const site = loadSiteHappyPathDefaults(args.siteId, env.LOGIN_CHECK_CONFIG_FILE?.trim());
  assertSiteHappyPathCheckEnabled(site);
  const defaultBase =
    args.target === "production"
      ? env.LOGIN_CHECK_BASE_URL?.trim() || site.productionBaseUrl
      : env.LOGIN_CHECK_BASE_URL?.trim();
  const baseUrl = args.baseUrl?.trim() || defaultBase;
  if (!baseUrl) {
    throw new Error("Base URL is required for preview and local. Pass --base-url.");
  }
  return {
    checkType: args.checkType,
    target: args.target,
    baseUrl: baseUrl.replace(/\/$/, ""),
    testEmail: env.LOGIN_CHECK_TEST_EMAIL?.trim() || site.testEmail || DEFAULT_TEST_EMAIL,
    requesterName: env.LOGIN_CHECK_REQUESTER_NAME?.trim() || site.requesterName,
    denyNote: env.LOGIN_CHECK_DENY_NOTE?.trim() || DEFAULT_DENY_NOTE,
    expectedApproverName:
      env.LOGIN_CHECK_EXPECTED_APPROVER_NAME?.trim() || site.expectedApproverName || DEFAULT_APPROVER_NAME,
    expectedApproverEmail: env.LOGIN_CHECK_EXPECTED_APPROVER_EMAIL?.trim() || undefined,
    siteId: site.siteId,
    whitelistPath: resolveWhitelistPath(site.siteId, env.LOGIN_CHECK_WHITELIST_FILE?.trim()),
    adminEmail: env.LOGIN_CHECK_ADMIN_EMAIL?.trim() || undefined,
    adminPassword: env.LOGIN_CHECK_ADMIN_PASSWORD || undefined,
    githubActions: env.GITHUB_ACTIONS?.trim() || undefined,
    githubEventName: env.GITHUB_EVENT_NAME?.trim() || undefined,
    productionHosts: site.productionHosts,
  };
}
