export const DEFAULT_TEST_EMAIL = "luca-happy-path-check@example.com";
export const DEFAULT_REQUESTER_NAME = "Automated Test Luca Happy Path Check";
export const DEFAULT_DENY_NOTE = "Automated test denial. Luca happy-path check. This is not a real access request.";
export const DEFAULT_APPROVER_NAME = "Michael";
export const PRODUCTION_HOST = "luca.ananda.org";
export const PRODUCTION_BASE_URL = "https://luca.ananda.org";
export const DEFAULT_SITE_ID = "ananda";
export const ENABLE_VALUE = "true";
export const SIGN_IN_APPROVER_ERROR = "Failed to fetch admin approvers";

export type CheckType = "daily" | "full";
export type CheckTarget = "production" | "preview" | "local";

export interface PendingRequest {
  requestId: string;
  requesterEmail: string;
  requesterName: string;
  adminEmail?: string;
  adminName?: string;
  adminLocation?: string;
  status?: string;
}

export interface Approver {
  name: string;
  email: string;
  location: string;
}

export interface ApproverRegion {
  name: string;
  admins: Approver[];
}

export interface HttpCall {
  method: string;
  url: string;
}

export function isCheckEnabled(value: string | undefined | null): boolean {
  return (value ?? "").trim().toLowerCase() === ENABLE_VALUE;
}

export function assertScheduledRunAllowed(enabledValue: string | undefined | null): void {
  if (!isCheckEnabled(enabledValue)) {
    throw new Error("Scheduled Luca happy-path check is off. Set LUCA_CHECK_ENABLED to true after Michael approves.");
  }
}

export function parseCheckType(value: string | undefined): CheckType {
  if (value === "daily" || value === "full") {
    return value;
  }
  throw new Error("Check type is required. Use --check daily or --check full.");
}

export function parseTarget(value: string | undefined): CheckTarget {
  if (value === "production" || value === "preview" || value === "local") {
    return value;
  }
  throw new Error("Target is required. Use --target preview, --target local, or --target production.");
}

export function emailDomain(email: string): string {
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Test email is invalid.");
  }
  return parts[1];
}

export function assertTestEmailNotWhitelisted(email: string, whitelist: string[]): void {
  const domain = emailDomain(email);
  const normalized = whitelist.map((item) => item.toLowerCase());
  if (normalized.includes(domain)) {
    throw new Error(
      `Test email domain ${domain} is on the pre-approved domain whitelist. The check cannot use this address.`
    );
  }
}

export function normalizeHostname(hostname: string): string {
  const stripped = hostname.trim().toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  const ipv6 = stripped.match(/^\[(.+)]$/);
  return ipv6 ? ipv6[1] : stripped;
}

export function hostnameOf(baseUrl: string): string {
  return normalizeHostname(new URL(baseUrl).hostname);
}

export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function isProductionHost(hostname: string): boolean {
  return !isLoopbackHost(hostname);
}

export function resolveEffectiveTarget(target: CheckTarget, baseUrl: string): CheckTarget {
  const host = hostnameOf(baseUrl);
  if (isProductionHost(host)) {
    return "production";
  }
  if (target === "production") {
    throw new Error(`Target production requires a remote host. Got ${host}.`);
  }
  return target;
}

export function assertFullCheckHostAllowed(
  checkType: CheckType,
  baseUrl: string,
  enabledValue: string | undefined | null
): void {
  if (checkType !== "full") {
    return;
  }
  if (isCheckEnabled(enabledValue)) {
    return;
  }
  if (!isLoopbackHost(hostnameOf(baseUrl))) {
    throw new Error(
      "Full check against a non-loopback host is blocked. Set LUCA_CHECK_ENABLED to true after Michael approves."
    );
  }
}

export function emailsMatch(actual: string | undefined, expected: string): boolean {
  return (actual ?? "").trim().toLowerCase() === expected.trim().toLowerCase();
}

export function namesMatchAutomatedTest(actual: string | undefined, expected: string): boolean {
  return (actual ?? "").trim().toLowerCase() === expected.trim().toLowerCase();
}

export function assertSafeToDeny(request: PendingRequest, testEmail: string, requesterName: string): void {
  if (!request.requestId || typeof request.requestId !== "string") {
    throw new Error("Refuse deny. Request ID is missing.");
  }
  if (!emailsMatch(request.requesterEmail, testEmail)) {
    throw new Error(`Refuse deny. Request ${request.requestId} email does not match the dedicated test email.`);
  }
  if (!namesMatchAutomatedTest(request.requesterName, requesterName)) {
    throw new Error(`Refuse deny. Request ${request.requestId} name is not the automated-test name.`);
  }
  if (request.status && request.status !== "pending") {
    throw new Error(`Refuse deny. Request ${request.requestId} status is ${request.status}, not pending.`);
  }
}

export function selectTestPendingRequests(
  requests: PendingRequest[],
  testEmail: string,
  requesterName: string
): { safe: PendingRequest[]; blocked: PendingRequest[] } {
  const forEmail = requests.filter((request) => emailsMatch(request.requesterEmail, testEmail));
  const safe = forEmail.filter((request) => namesMatchAutomatedTest(request.requesterName, requesterName));
  const blocked = forEmail.filter((request) => !namesMatchAutomatedTest(request.requesterName, requesterName));
  return { safe, blocked };
}

export function findMichaelApprover(
  regions: ApproverRegion[],
  expectedFirstName: string,
  expectedEmail?: string
): Approver {
  const first = expectedFirstName.trim().toLowerCase();
  const all = regions.flatMap((region) => region.admins || []);
  if (expectedEmail) {
    const match = all.find((admin) => emailsMatch(admin.email, expectedEmail));
    if (!match) {
      throw new Error("Admin list does not include the expected approver email.");
    }
    if (!match.name.toLowerCase().includes(first)) {
      throw new Error(`Expected approver name does not include ${expectedFirstName}.`);
    }
    return match;
  }
  const byName = all.filter((admin) => {
    const nameFirst = admin.name.trim().split(/\s+/)[0]?.toLowerCase();
    return nameFirst === first;
  });
  if (byName.length === 0) {
    throw new Error(`Admin list does not include ${expectedFirstName}.`);
  }
  if (byName.length > 1) {
    throw new Error(`Admin list has more than one ${expectedFirstName}. Set LUCA_CHECK_EXPECTED_APPROVER_EMAIL.`);
  }
  return byName[0];
}

export function assertDailyCallsAreReadOnly(calls: HttpCall[]): void {
  const writes = calls.filter((call) => {
    const method = call.method.toUpperCase();
    return method !== "GET" && method !== "HEAD";
  });
  if (writes.length > 0) {
    const methods = writes.map((call) => call.method.toUpperCase()).join(", ");
    throw new Error(`Daily check sent a write request: ${methods}.`);
  }
}

export function rawHtmlHasEmailInput(html: string): boolean {
  return /id\s*=\s*["']email-input["']/i.test(html);
}

export function assertSignInPageHealthy(html: string, status: number): void {
  if (status < 200 || status >= 400) {
    throw new Error(`Sign-in page failed with HTTP ${status}.`);
  }
  if (html.toLowerCase().includes(SIGN_IN_APPROVER_ERROR.toLowerCase())) {
    throw new Error(`Sign-in page shows "${SIGN_IN_APPROVER_ERROR}".`);
  }
}

export function classifyLoginLinkResponse(data: {
  next?: string;
  message?: string;
  isWhitelisted?: boolean;
}): "request-approval" | "request-pending" {
  if (data.next === "request-approval") {
    return "request-approval";
  }
  if (data.next === "request-pending") {
    return "request-pending";
  }
  if (data.message === "login-link-sent") {
    throw new Error("Test email is a known user. The check needs an unused address.");
  }
  if (data.message === "activation-sent" || data.isWhitelisted) {
    throw new Error("Test email domain is pre-approved. The check skipped admin approval.");
  }
  throw new Error("Sign-in did not move to the access-request form.");
}

export function pendingHasRequest(requests: PendingRequest[], requestId: string): boolean {
  return requests.some((request) => request.requestId === requestId && request.status !== "denied");
}
