/** @jest-environment node */

import jwt from "jsonwebtoken";
import {
  AUTH_TOKEN_COOKIE_NAME,
  buildSemanticChatAuthHeaders,
  generateSemanticTestToken,
  siteRequiresLogin,
} from "./semanticChatTestAuth";

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn(),
}));

import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";

const mockLoadSiteConfigSync = loadSiteConfigSync as jest.MockedFunction<typeof loadSiteConfigSync>;

describe("semanticChatTestAuth", () => {
  const previousSecureToken = process.env.SECURE_TOKEN;
  const previousSemanticFlag = process.env.RUN_SEMANTIC_TESTS;
  const previousLocationFlag = process.env.RUN_LOCATION_TESTS;

  afterEach(() => {
    process.env.SECURE_TOKEN = previousSecureToken;
    process.env.RUN_SEMANTIC_TESTS = previousSemanticFlag;
    process.env.RUN_LOCATION_TESTS = previousLocationFlag;
    mockLoadSiteConfigSync.mockReset();
  });

  it("uses the authToken cookie name that proxy.ts verifies", () => {
    expect(AUTH_TOKEN_COOKIE_NAME).toBe("authToken");
  });

  it("adds the authToken cookie when login is required", () => {
    const token = "signed-jwt";
    const headers = buildSemanticChatAuthHeaders(token, { Origin: "http://127.0.0.1:3000" }, true);
    expect(headers.Authorization).toBe(`Bearer ${token}`);
    expect(headers.Cookie).toBe(`${AUTH_TOKEN_COOKIE_NAME}=${token}`);
    expect(headers.Origin).toBe("http://127.0.0.1:3000");
  });

  it("omits the cookie when login is not required", () => {
    const headers = buildSemanticChatAuthHeaders("signed-jwt", {}, false);
    expect(headers.Authorization).toBe("Bearer signed-jwt");
    expect(headers.Cookie).toBeUndefined();
  });

  it("does not add a cookie for an empty token", () => {
    const headers = buildSemanticChatAuthHeaders("", {}, true);
    expect(headers.Authorization).toBe("Bearer ");
    expect(headers.Cookie).toBeUndefined();
  });

  it("appends authToken onto an existing Cookie header", () => {
    const headers = buildSemanticChatAuthHeaders("signed-jwt", { Cookie: "uuid=abc" }, true);
    expect(headers.Cookie).toBe(`uuid=abc; ${AUTH_TOKEN_COOKIE_NAME}=signed-jwt`);
  });

  it("reads requireLogin from site config with no site-name branch", () => {
    mockLoadSiteConfigSync.mockReturnValue({ requireLogin: true } as ReturnType<typeof loadSiteConfigSync>);
    expect(siteRequiresLogin("any-site")).toBe(true);
    expect(mockLoadSiteConfigSync).toHaveBeenCalledWith("any-site");

    mockLoadSiteConfigSync.mockReturnValue({ requireLogin: false } as ReturnType<typeof loadSiteConfigSync>);
    expect(siteRequiresLogin("other-site")).toBe(false);
  });

  it("treats a missing site config as login not required", () => {
    mockLoadSiteConfigSync.mockReturnValue(null);
    expect(siteRequiresLogin()).toBe(false);
  });

  it("signs a JWT with issuer, audience, and optional uuid", () => {
    process.env.SECURE_TOKEN = "unit-test-secure-token";
    delete process.env.RUN_SEMANTIC_TESTS;
    delete process.env.RUN_LOCATION_TESTS;
    const token = generateSemanticTestToken({ client: "web", uuid: "11111111-1111-4111-8111-111111111111" });
    const payload = jwt.verify(token, "unit-test-secure-token", {
      algorithms: ["HS256"],
      issuer: "mega-rag-chatbot",
      audience: "mega-rag-chatbot-users",
    }) as jwt.JwtPayload;
    expect(payload.client).toBe("web");
    expect(payload.uuid).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("returns a mock token when the live suite is off and SECURE_TOKEN is unset", () => {
    delete process.env.SECURE_TOKEN;
    delete process.env.RUN_SEMANTIC_TESTS;
    delete process.env.RUN_LOCATION_TESTS;
    expect(generateSemanticTestToken()).toBe("mock-jwt-token-for-testing");
  });

  it("throws when the live suite is on and SECURE_TOKEN is unset", () => {
    delete process.env.SECURE_TOKEN;
    process.env.RUN_SEMANTIC_TESTS = "true";
    expect(() => generateSemanticTestToken()).toThrow(/SECURE_TOKEN/);
  });
});
