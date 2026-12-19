/**
 * Middleware regressions from the per-fix security list.
 *
 * @jest-environment node
 */

import { NextRequest } from "next/server";
import {
  middleware,
  sensitiveFiles,
  isStaticAsset,
  isSensitiveFilePath,
  isLoginExemptStaticAsset,
  buildContentSecurityPolicy,
  createCspNonce,
  logSuspiciousActivity,
} from "../src/proxy";
import { sendOpsAlert } from "@/utils/server/emailOps";

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn(),
}));

jest.mock("@/utils/server/emailOps", () => ({
  sendOpsAlert: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/libraryAccessMiddlewareGate", () => ({
  applyComputedLibraryAccessOverrides: jest.fn((_headers: Headers) => []),
}));

jest.mock("@/config/publicPaths", () => ({
  getAllPublicPaths: jest.fn(() => ["/login", "/share/", "/answers/"]),
  PUBLIC_PATHS: {
    noLoginPublicPages: ["/answers"],
    noLoginPublicApis: ["/api/answers"],
  },
}));

jest.mock("@/utils/server/corsMiddleware", () => ({
  createErrorCorsHeaders: jest.fn(() => ({})),
  handleCors: jest.fn(() => null),
  addCorsHeaders: jest.fn((response: Response) => response),
}));

jest.mock("@/utils/server/ipUtils", () => ({
  getClientIp: jest.fn(() => "127.0.0.1"),
}));

const { loadSiteConfigSync } = jest.requireMock("@/utils/server/loadSiteConfig") as {
  loadSiteConfigSync: jest.Mock;
};
const mockSendOpsAlert = sendOpsAlert as jest.MockedFunction<typeof sendOpsAlert>;

function makeRequest(path: string, init?: ConstructorParameters<typeof NextRequest>[1]): NextRequest {
  return new NextRequest(`http://localhost${path}`, init);
}

function requestNonce(response: { headers: { get(name: string): string | null } }): string | null {
  return response.headers.get("x-middleware-request-x-nonce");
}

function loginRequiredConfig() {
  return {
    siteId: "ananda",
    requireLogin: true,
    allowedFrontEndDomains: ["localhost:3000"],
  };
}

describe("middleware exports", () => {
  it("exports a non-empty sensitiveFiles list", () => {
    expect(Array.isArray(sensitiveFiles)).toBe(true);
    expect(sensitiveFiles.length).toBeGreaterThan(0);
    expect(sensitiveFiles).toEqual(
      expect.arrayContaining([".env", ".git", "package.json", "firebase.prod.json"])
    );
  });

  it("unit-tests isStaticAsset(path)", () => {
    expect(isStaticAsset("/logo.png")).toBe(true);
    expect(isStaticAsset("/foo/app.js")).toBe(true);
    expect(isStaticAsset("/styles.css")).toBe(true);
    expect(isStaticAsset("/admin")).toBe(false);
    expect(isStaticAsset("/apipng")).toBe(false);
    expect(isStaticAsset("/x.php")).toBe(false);
    expect(isStaticAsset("/secret.png.html")).toBe(false);
    expect(isStaticAsset("/folder\\png")).toBe(false);
  });

  it("does not treat API or Next data paths as login-exempt static assets", () => {
    expect(isLoginExemptStaticAsset("/logo.png")).toBe(true);
    expect(isLoginExemptStaticAsset("/foo/app.js")).toBe(true);
    expect(isLoginExemptStaticAsset("/api/x.js")).toBe(false);
    expect(isLoginExemptStaticAsset("/api/document/abc.png")).toBe(false);
    expect(isLoginExemptStaticAsset("/_next/data/build/page.json")).toBe(false);
  });

  it("matches sensitive markers on path segments, not substrings", () => {
    expect(isSensitiveFilePath("/.env")).toBe(true);
    expect(isSensitiveFilePath("/.env.local")).toBe(true);
    expect(isSensitiveFilePath("/.git/config")).toBe(true);
    expect(isSensitiveFilePath("/x.envelope")).toBe(false);
    expect(isSensitiveFilePath("/.github")).toBe(false);
    expect(isSensitiveFilePath("/.github/workflows/ci.yml")).toBe(false);
  });
});

describe("middleware fail-closed config and sensitive files", () => {
  const originalSiteId = process.env.SITE_ID;

  beforeEach(() => {
    loadSiteConfigSync.mockReset();
    loadSiteConfigSync.mockReturnValue({
      siteId: "ananda",
      requireLogin: false,
      allowedFrontEndDomains: ["localhost:3000"],
    });
    process.env.SITE_ID = "ananda";
  });

  afterEach(() => {
    if (originalSiteId === undefined) {
      delete process.env.SITE_ID;
    } else {
      process.env.SITE_ID = originalSiteId;
    }
  });

  it("does not return 200 when siteConfig is null on a private path", () => {
    loadSiteConfigSync.mockReturnValue(null);
    const response = middleware(makeRequest("/admin"));
    expect(response.status).not.toBe(200);
    expect([500, 503, 307, 308].includes(response.status) || (response.headers.get("location") || "").includes("/login")).toBe(
      true
    );
    expect(response.status).toBe(503);
  });

  it.each(["/.env", "/.git/config", "/package.json", "/firebase.prod.json", "/.ENV"])(
    "blocks %s and logs suspicious activity",
    (path) => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      const response = middleware(makeRequest(path));
      expect([403, 404]).toContain(response.status);
      expect(isSensitiveFilePath(path)).toBe(true);
      expect(warn).toHaveBeenCalled();
      const logged = warn.mock.calls.some((args) => String(args[0]).includes("Attempt to access potentially sensitive file"));
      expect(logged).toBe(true);
      warn.mockRestore();
    }
  );

  it("does not block benign paths that only contain a sensitive substring", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const path of ["/x.envelope", "/.github"]) {
      expect(isSensitiveFilePath(path)).toBe(false);
      const response = middleware(makeRequest(path));
      expect(response.status).not.toBe(403);
    }
    warn.mockRestore();
  });

  it("logSuspiciousActivity is exported and writes a warning", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    logSuspiciousActivity(makeRequest("/admin"), "unit-test");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("middleware requireLogin static vs private paths", () => {
  beforeEach(() => {
    loadSiteConfigSync.mockReset();
    loadSiteConfigSync.mockReturnValue(loginRequiredConfig());
    process.env.SITE_ID = "ananda";
    mockSendOpsAlert.mockReset();
    mockSendOpsAlert.mockResolvedValue(true);
  });

  it("lets static assets through without a cookie", () => {
    for (const path of ["/logo.png", "/foo/app.js"]) {
      const response = middleware(makeRequest(path));
      expect(response.status).not.toBe(401);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("still requires auth for non-static lookalikes", () => {
    for (const path of ["/admin", "/apipng", "/x.php", "/secret.png.html"]) {
      const response = middleware(makeRequest(path));
      const location = response.headers.get("location") || "";
      expect(response.status === 401 || location.includes("/login")).toBe(true);
    }
  });

  it("still requires login for API paths that end in a static extension", () => {
    for (const path of ["/api/x.js", "/api/document/abc.png"]) {
      const response = middleware(makeRequest(path));
      expect(response.status).toBe(401);
      expect(isLoginExemptStaticAsset(path)).toBe(false);
    }
  });

  it("still requires login when /_next/ appears after /api/", () => {
    const response = middleware(makeRequest("/api/foo/_next/x"));
    expect(response.status).toBe(401);
  });

  it("returns 401 and sends a throttled ops alert for /api/admin/approvers", async () => {
    const response = middleware(makeRequest("/api/admin/approvers"));
    expect(response.status).toBe(401);
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockSendOpsAlert).toHaveBeenCalledWith(
      "Admin approver list failure",
      expect.stringContaining("status 401"),
      expect.objectContaining({
        context: expect.objectContaining({
          endpoint: "/api/admin/approvers",
        }),
      }),
      expect.objectContaining({
        throttleKey: expect.stringMatching(/^admin-approvers:.+:auth-401$/),
        throttleMs: 15 * 60 * 1000,
      })
    );
  });

  it("still returns 401 when the approvers ops alert rejects", async () => {
    mockSendOpsAlert.mockRejectedValueOnce(new Error("SES down"));
    const response = middleware(makeRequest("/api/admin/approvers"));
    expect(response.status).toBe(401);
    await new Promise((resolve) => setImmediate(resolve));
  });
});

describe("middleware non-login site does not alert for /api/admin/approvers", () => {
  beforeEach(() => {
    loadSiteConfigSync.mockReset();
    loadSiteConfigSync.mockReturnValue({
      siteId: "crystal",
      requireLogin: false,
      allowedFrontEndDomains: ["localhost:3000"],
    });
    process.env.SITE_ID = "crystal";
    mockSendOpsAlert.mockReset();
    mockSendOpsAlert.mockResolvedValue(true);
  });

  it("does not return 401 or send an ops alert", () => {
    const response = middleware(makeRequest("/api/admin/approvers"));
    expect(response.status).not.toBe(401);
    expect(response.status).not.toBe(403);
    expect(mockSendOpsAlert).not.toHaveBeenCalled();
  });
});

describe("middleware CSP nonce", () => {
  beforeEach(() => {
    loadSiteConfigSync.mockReset();
    loadSiteConfigSync.mockReturnValue({
      siteId: "ananda",
      requireLogin: false,
      allowedFrontEndDomains: ["localhost:3000"],
    });
    process.env.SITE_ID = "ananda";
  });

  it("puts script-src 'nonce-<x>' equal to the request x-nonce header", () => {
    const response = middleware(makeRequest("/"));
    const nonce = requestNonce(response);
    const csp = response.headers.get("content-security-policy") || "";
    expect(nonce).toBeTruthy();
    expect(response.headers.get("x-nonce")).toBeNull();
    expect(csp).toContain(`script-src`);
    expect(csp).toContain(`'nonce-${nonce}'`);
  });

  it("omits unsafe-inline and unsafe-eval from production script-src", () => {
    const nonce = createCspNonce();
    const csp = buildContentSecurityPolicy(nonce, true);
    const scriptSrc = csp.split(";").find((part) => part.trim().startsWith("script-src")) || "";
    expect(scriptSrc).toContain(`'nonce-${nonce}'`);
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).not.toContain("unsafe-eval");
  });

  it("uses a distinct base64 nonce of 16 bytes per request", () => {
    const first = createCspNonce();
    const second = createCspNonce();
    expect(first).not.toBe(second);
    expect(Buffer.from(first, "base64").length).toBe(16);
    expect(Buffer.from(second, "base64").length).toBe(16);

    const a = middleware(makeRequest("/"));
    const b = middleware(makeRequest("/"));
    expect(requestNonce(a)).toBeTruthy();
    expect(requestNonce(a)).not.toBe(requestNonce(b));
    expect(a.headers.get("x-nonce")).toBeNull();
    expect(b.headers.get("x-nonce")).toBeNull();
  });
});
