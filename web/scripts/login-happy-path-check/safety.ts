import fs from "fs";
import path from "path";

export const DEFAULT_TEST_EMAIL = "login-happy-path-check@example.com";
export const DEFAULT_DENY_NOTE =
  "Automated test denial. Login happy-path check. This is not a real access request.";
export const DEFAULT_APPROVER_NAME = "Michael";
export const SIGN_IN_APPROVER_ERROR = "Failed to fetch admin approvers";
export const SCHEDULE_EVENT = "schedule";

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

export interface SiteHappyPathDefaults {
  siteId: string;
  enabled: boolean;
  requireLogin: boolean;
  productionBaseUrl: string;
  productionHosts: string[];
  requesterName: string;
  testEmail?: string;
  expectedApproverName?: string;
}

interface RawHappyPathCheck {
  enabled?: boolean;
  productionBaseUrl?: string;
  productionHosts?: string[];
  requesterName?: string;
  testEmail?: string;
  expectedApproverName?: string;
}

interface RawSiteConfig {
  requireLogin?: boolean;
  accessControl?: { originUrl?: string };
  happyPathCheck?: RawHappyPathCheck;
}

export function resolveSiteConfigPath(explicitPath?: string): string {
  const candidates = [
    explicitPath,
    path.resolve(process.cwd(), "web", "site-config", "config.json"),
    path.resolve(process.cwd(), "site-config", "config.json"),
  ].filter((item): item is string => Boolean(item));
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error("Site config file was not found.");
  }
  return found;
}

function readAllSiteConfigs(configPath?: string): Record<string, RawSiteConfig> {
  const raw = fs.readFileSync(resolveSiteConfigPath(configPath), "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Site config file is invalid.");
  }
  return parsed as Record<string, RawSiteConfig>;
}

export function listEnabledHappyPathSiteIds(configPath?: string): string[] {
  return Object.entries(readAllSiteConfigs(configPath))
    .filter(([, site]) => site?.happyPathCheck?.enabled === true)
    .map(([siteId]) => siteId);
}

export function loadSiteHappyPathDefaults(siteId: string, configPath?: string): SiteHappyPathDefaults {
  const site = readAllSiteConfigs(configPath)[siteId];
  if (!site) {
    throw new Error(`Site config does not include site ${siteId}.`);
  }
  const happy = site.happyPathCheck || {};
  const productionBaseUrl = (happy.productionBaseUrl || site.accessControl?.originUrl || "").trim().replace(/\/$/, "");
  const hosts = [...(happy.productionHosts || [])];
  if (productionBaseUrl) {
    hosts.push(hostnameOf(productionBaseUrl));
  }
  const productionHosts = [...new Set(hosts.map((item) => normalizeHostname(item)).filter(Boolean))];
  return {
    siteId,
    enabled: happy.enabled === true,
    requireLogin: site.requireLogin === true,
    productionBaseUrl,
    productionHosts,
    requesterName: (happy.requesterName || "").trim(),
    testEmail: happy.testEmail?.trim() || undefined,
    expectedApproverName: happy.expectedApproverName?.trim() || undefined,
  };
}

export function assertSiteHappyPathCheckEnabled(site: SiteHappyPathDefaults): void {
  if (!site.requireLogin) {
    throw new Error(`Login happy-path check requires requireLogin on site ${site.siteId}.`);
  }
  if (!site.enabled) {
    throw new Error(`Login happy-path check is off for site ${site.siteId}.`);
  }
  if (!site.productionBaseUrl) {
    throw new Error(`Site ${site.siteId} has no happyPathCheck.productionBaseUrl or accessControl.originUrl.`);
  }
  if (!site.requesterName) {
    throw new Error(`Site ${site.siteId} has no happyPathCheck.requesterName.`);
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

export function isConfiguredProductionHost(hostname: string, productionHosts: string[]): boolean {
  const host = normalizeHostname(hostname);
  if (productionHosts.length === 0) {
    return !isLoopbackHost(host);
  }
  return productionHosts.some((item) => normalizeHostname(item) === host);
}

export function resolveEffectiveTarget(target: CheckTarget, baseUrl: string, productionHosts: string[]): CheckTarget {
  const host = hostnameOf(baseUrl);
  if (isConfiguredProductionHost(host, productionHosts)) {
    return "production";
  }
  if (target === "production") {
    throw new Error(`Target production requires a production host. Got ${host}.`);
  }
  return target;
}

export function isScheduledGitHubRun(
  githubActions: string | undefined | null,
  githubEventName: string | undefined | null
): boolean {
  if ((githubActions ?? "").trim() !== "true") {
    return false;
  }
  return (githubEventName ?? "").trim() === SCHEDULE_EVENT;
}

export function assertFullCheckHostAllowed(
  checkType: CheckType,
  baseUrl: string,
  githubActions: string | undefined | null,
  githubEventName: string | undefined | null
): void {
  if (checkType !== "full") {
    return;
  }
  const host = hostnameOf(baseUrl);
  if (isLoopbackHost(host)) {
    return;
  }
  if (isScheduledGitHubRun(githubActions, githubEventName)) {
    return;
  }
  throw new Error(
    "Full check against a non-loopback host is blocked for manual runs. Scheduled runs can target production."
  );
}

export function assertFullCheckAdminCredentials(
  adminEmail: string | undefined | null,
  adminPassword: string | undefined | null
): void {
  const email = (adminEmail ?? "").trim();
  const password = (adminPassword ?? "").trim();
  if (!email || !password) {
    throw new Error("Full check needs LOGIN_CHECK_ADMIN_EMAIL and LOGIN_CHECK_ADMIN_PASSWORD.");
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
    throw new Error(`Admin list has more than one ${expectedFirstName}. Set LOGIN_CHECK_EXPECTED_APPROVER_EMAIL.`);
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
