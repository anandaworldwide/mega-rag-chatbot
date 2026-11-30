/**
 * Tests for the Password Login API endpoint
 */

import crypto from "crypto";
import { createMocks } from "node-mocks-http";
import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/auth/loginWithPassword";

const FRESH_UUID = "00000000-0000-4000-8000-000000000000";
const VISITOR_UUID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ACCOUNT_UUID = "11111111-1111-1111-1111-111111111111";

function signUuidCookie(uuid: string): string {
  const secretKey = crypto.createHash("sha256").update(process.env.SECRET_KEY as string).digest();
  return `${uuid}--${crypto.createHmac("sha256", secretKey).update(uuid).digest("hex")}`;
}

jest.mock("bcryptjs", () => ({
  compare: jest.fn(),
}));

const setCookieMock = jest.fn();
const getCookieMock = jest.fn();
jest.mock("cookies", () => {
  return jest.fn().mockImplementation(() => ({
    set: setCookieMock,
    get: getCookieMock,
  }));
});

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
  decrementRateLimitCounter: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/env", () => ({
  isDevelopment: jest.fn().mockReturnValue(true),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn(),
}));

jest.mock("jsonwebtoken", () => ({
  sign: jest.fn().mockReturnValue("mock-jwt-token"),
}));

jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreGet: jest.fn(),
}));

jest.mock("@/utils/server/firestoreUtils", () => ({
  getUsersCollectionName: jest.fn().mockReturnValue("users"),
}));

jest.mock("@/utils/server/passwordUtils", () => ({
  comparePassword: jest.fn(),
}));

jest.mock("@/utils/server/uuidUtils", () => {
  const actual = jest.requireActual("@/utils/server/uuidUtils");
  return {
    ...actual,
    createSignedUUIDCookie: jest.fn((uuid: string) => `signed:${uuid}`),
  };
});

jest.mock("@/utils/server/auditLog", () => ({
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/server/blacklist", () => ({
  isEmailBlacklisted: jest.fn().mockResolvedValue(false),
  isLoginBlockedByBlacklist: jest.fn().mockResolvedValue(false),
  getLoginBlacklistGate: jest.fn().mockResolvedValue({ listed: false, unavailable: false }),
}));

jest.mock("@/utils/server/apiMiddleware", () => ({
  withApiMiddleware: jest.fn((h) => h),
}));

jest.mock("firebase-admin", () => ({
  firestore: {
    Timestamp: {
      now: jest.fn(() => ({ seconds: 1, nanoseconds: 0 })),
    },
  },
}));

const mockRunTransaction = jest.fn();
jest.mock("@/services/firebase", () => ({
  db: {
    collection: jest.fn(() => ({
      doc: jest.fn(() => ({})),
    })),
    runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
  },
}));

import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import { firestoreGet } from "@/utils/server/firestoreRetryUtils";
import { comparePassword } from "@/utils/server/passwordUtils";
import { decrementRateLimitCounter, genericRateLimiter } from "@/utils/server/genericRateLimiter";

const mockLoadSiteConfigSync = loadSiteConfigSync as jest.MockedFunction<typeof loadSiteConfigSync>;
const mockFirestoreGet = firestoreGet as jest.MockedFunction<typeof firestoreGet>;
const mockComparePassword = comparePassword as jest.MockedFunction<typeof comparePassword>;
const mockGenericRateLimiter = genericRateLimiter as jest.MockedFunction<typeof genericRateLimiter>;
const mockDecrementRateLimitCounter = decrementRateLimitCounter as jest.MockedFunction<
  typeof decrementRateLimitCounter
>;

describe("Password Login API", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCookieMock.mockReset();
    process.env.SECURE_TOKEN = "test-secret";
    mockLoadSiteConfigSync.mockReturnValue({ requireLogin: true } as any);
    mockGenericRateLimiter.mockResolvedValue(true);
    mockDecrementRateLimitCounter.mockResolvedValue(undefined);
    mockRunTransaction.mockImplementation(async (fn) => {
      const tx = {
        get: jest.fn().mockResolvedValue({
          exists: true,
          get: (field: string) => (field === "uuid" ? "11111111-1111-1111-1111-111111111111" : undefined),
        }),
        set: jest.fn(),
      };
      await fn(tx);
    });
  });

  it("should return 405 for non-POST requests", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "GET" });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(405);
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 403 when requireLogin is false", async () => {
    mockLoadSiteConfigSync.mockReturnValue({ requireLogin: false } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(403);
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns access denied when blacklisted", async () => {
    process.env.SITE_ID = "test-site";
    const blacklist = await import("@/utils/server/blacklist");
    jest.mocked(blacklist.getLoginBlacklistGate).mockResolvedValueOnce({ listed: true, unavailable: false });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "bad@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(403);
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("continues login when the blacklist cannot be loaded", async () => {
    process.env.SITE_ID = "test-site";
    const blacklist = await import("@/utils/server/blacklist");
    const { writeAuditLog } = await import("@/utils/server/auditLog");
    jest.mocked(blacklist.getLoginBlacklistGate).mockResolvedValueOnce({ listed: false, unavailable: true });
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        passwordHash: "hash",
        role: "user",
        uuid: "11111111-1111-1111-1111-111111111111",
      }),
    } as any);
    mockComparePassword.mockResolvedValueOnce(true);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);

    expect(res._getStatusCode()).toBe(200);
    expect(res._getJSONData()).toEqual({ message: "ok" });
    expect(writeAuditLog).toHaveBeenCalledWith(req, "blacklist_unavailable", "user@example.com", {
      endpoint: "loginWithPassword",
    });
    expect(writeAuditLog).not.toHaveBeenCalledWith(req, "blacklist_block", expect.anything(), expect.anything());
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledTimes(1);
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledWith(req, "login-password");
  });

  it("returns 400 when email is missing", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(400);
    expect(res._getJSONData().error).toBe("Email is required");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 400 when password is missing", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(400);
    expect(res._getJSONData().error).toBe("Password is required");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 400 when user not found", async () => {
    mockFirestoreGet.mockResolvedValueOnce({ exists: false } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "missing@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(400);
    expect(res._getJSONData().error).toBe("Invalid email or password");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 400 when account not activated", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ inviteStatus: "pending", passwordHash: "hash" }),
    } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "pending@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(400);
    expect(res._getJSONData().error).toBe("Account not activated");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 400 when password is incorrect", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ inviteStatus: "accepted", passwordHash: "hash" }),
    } as any);
    mockComparePassword.mockResolvedValueOnce(false);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "WrongPass1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(400);
    expect(res._getJSONData().error).toBe("Invalid email or password");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 400 when no password is set", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ inviteStatus: "accepted" }),
    } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(400);
    expect(res._getJSONData().error).toBe("Invalid email or password");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 200 and sets cookies on successful login", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        passwordHash: "hash",
        role: "user",
        uuid: "11111111-1111-1111-1111-111111111111",
      }),
    } as any);
    mockComparePassword.mockResolvedValueOnce(true);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(200);
    expect(res._getJSONData()).toEqual({ message: "ok" });
    expect(setCookieMock).toHaveBeenCalledWith("authToken", "mock-jwt-token", expect.any(Object));
    expect(setCookieMock).toHaveBeenCalledWith("uuid", expect.any(String), expect.any(Object));
    expect(setCookieMock).toHaveBeenCalledWith("hasSession", "1", expect.any(Object));
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledTimes(1);
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledWith(req, "login-password");
    expect(mockGenericRateLimiter).toHaveBeenCalledWith(req, res, {
      windowMs: 15 * 60 * 1000,
      max: 10,
      name: "login-password",
    });
  });

  it("still returns 200 when decrement fails after the session is issued", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        passwordHash: "hash",
        role: "user",
        uuid: "11111111-1111-1111-1111-111111111111",
      }),
    } as any);
    mockComparePassword.mockResolvedValueOnce(true);
    mockDecrementRateLimitCounter.mockRejectedValueOnce(new Error("decrement failed"));
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(200);
    expect(res._getJSONData()).toEqual({ message: "ok" });
    expect(setCookieMock).toHaveBeenCalledWith("authToken", "mock-jwt-token", expect.any(Object));
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it("stops when rate limiter denies request", async () => {
    mockGenericRateLimiter.mockResolvedValueOnce(false);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(mockFirestoreGet).not.toHaveBeenCalled();
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  describe("visitor uuid adoption for new accounts", () => {
    function mockTransactionWithoutAccountUuid() {
      mockRunTransaction.mockImplementation(async (fn) => {
        let isUserSnap = true;
        const tx = {
          get: jest.fn().mockImplementation(async () => {
            if (isUserSnap) {
              isUserSnap = false;
              return {
                exists: true,
                get: () => undefined,
                data: () => ({}),
              };
            }
            return { exists: false, get: () => undefined };
          }),
          set: jest.fn(),
        };
        await fn(tx);
      });
    }

    async function loginWithoutAccountUuid() {
      mockFirestoreGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({
          inviteStatus: "accepted",
          passwordHash: "hash",
          role: "user",
        }),
      } as any);
      mockComparePassword.mockResolvedValueOnce(true);
      mockTransactionWithoutAccountUuid();

      const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
        method: "POST",
        body: { email: "user@example.com", password: "Password1" },
      });
      await handler(req, res);
      return res;
    }

    it("assigns a fresh id when the visitor cookie is unsigned", async () => {
      getCookieMock.mockImplementation((name: string) => (name === "uuid" ? VISITOR_UUID : undefined));

      const res = await loginWithoutAccountUuid();

      expect(res._getStatusCode()).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });

    it("assigns a fresh id when the visitor cookie signature is invalid", async () => {
      getCookieMock.mockImplementation((name: string) =>
        name === "uuid" ? `${VISITOR_UUID}--${"a".repeat(64)}` : undefined
      );

      const res = await loginWithoutAccountUuid();

      expect(res._getStatusCode()).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });

    it("adopts the visitor id when the signed cookie is valid", async () => {
      getCookieMock.mockImplementation((name: string) =>
        name === "uuid" ? signUuidCookie(VISITOR_UUID) : undefined
      );

      const res = await loginWithoutAccountUuid();

      expect(res._getStatusCode()).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${VISITOR_UUID}`, expect.any(Object));
    });

    it("assigns a fresh id when the visitor cookie is missing", async () => {
      const res = await loginWithoutAccountUuid();

      expect(res._getStatusCode()).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });
  });

  it("keeps the stored account uuid when a different signed visitor cookie is present", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        passwordHash: "hash",
        role: "user",
        uuid: ACCOUNT_UUID,
      }),
    } as any);
    mockComparePassword.mockResolvedValueOnce(true);
    getCookieMock.mockImplementation((name: string) =>
      name === "uuid" ? signUuidCookie(VISITOR_UUID) : undefined
    );

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);

    expect(res._getStatusCode()).toBe(200);
    expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${ACCOUNT_UUID}`, expect.any(Object));
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledTimes(1);
    expect(mockDecrementRateLimitCounter).toHaveBeenCalledWith(req, "login-password");
  });

  it("returns 503 when database is not available and does not decrement", async () => {
    const firebase = jest.requireMock("@/services/firebase");
    const originalDb = firebase.db;
    firebase.db = null;
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);
    firebase.db = originalDb;
    expect(res._getStatusCode()).toBe(503);
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 500 when JWT secret is missing and does not decrement", async () => {
    delete process.env.SECURE_TOKEN;
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        passwordHash: "hash",
        role: "user",
        uuid: ACCOUNT_UUID,
      }),
    } as any);
    mockComparePassword.mockResolvedValueOnce(true);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);

    expect(res._getStatusCode()).toBe(500);
    expect(res._getJSONData().error).toBe("JWT secret missing");
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });

  it("returns 500 on unexpected errors and does not decrement", async () => {
    mockFirestoreGet.mockRejectedValueOnce(new Error("boom"));
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com", password: "Password1" },
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(500);
    expect(mockDecrementRateLimitCounter).not.toHaveBeenCalled();
  });
});
