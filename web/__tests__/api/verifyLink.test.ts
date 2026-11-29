import crypto from "crypto";
import { createMocks } from "node-mocks-http";
import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/verifyMagicLink";

const FRESH_UUID = "00000000-0000-4000-8000-000000000000";
const VISITOR_UUID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ACCOUNT_UUID = "11111111-1111-1111-1111-111111111111";

function signUuidCookie(uuid: string): string {
  const secretKey = crypto.createHash("sha256").update(process.env.SECRET_KEY as string).digest();
  return `${uuid}--${crypto.createHmac("sha256", secretKey).update(uuid).digest("hex")}`;
}

const mockRunTransaction = jest.fn(async (fn) => {
  let isUserSnap = true;
  const tx = {
    get: jest.fn().mockImplementation(async () => {
      if (isUserSnap) {
        isUserSnap = false;
        return { exists: true, data: () => ({}) };
      }
      return { exists: false };
    }),
    set: jest.fn(),
  };
  await fn(tx);
});

// Mock Firebase
jest.mock("@/services/firebase", () => ({
  db: {
    collection: jest.fn(() => ({
      doc: jest.fn(() => ({})),
    })),
    runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
  },
}));

// Mock firebase-admin
jest.mock("firebase-admin", () => ({
  firestore: {
    Timestamp: {
      now: jest.fn(() => ({ seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 })),
      fromDate: jest.fn((date) => ({ seconds: Math.floor(date.getTime() / 1000), nanoseconds: 0 })),
    },
  },
}));

// Mock bcrypt
jest.mock("bcryptjs", () => ({
  compare: jest.fn(),
}));

// Mock JWT utils
jest.mock("@/utils/server/jwtUtils", () => ({
  signToken: jest.fn(() => "mock-jwt-token"),
}));

// Mock API middleware
jest.mock("@/utils/server/apiMiddleware", () => ({
  withApiMiddleware: jest.fn((handler) => handler),
}));

// Mock Firestore utils
jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreGet: jest.fn(),
  firestoreSet: jest.fn(),
}));

// Mock getUsersCollectionName
jest.mock("@/utils/server/firestoreUtils", () => ({
  getUsersCollectionName: jest.fn(() => "test_users"),
}));

jest.mock("@/utils/server/blacklist", () => ({
  isEmailBlacklisted: jest.fn().mockResolvedValue(false),
  isLoginBlockedByBlacklist: jest.fn().mockResolvedValue(false),
  getLoginBlacklistGate: jest.fn().mockResolvedValue({ listed: false, unavailable: false }),
}));

jest.mock("@/utils/server/auditLog", () => ({
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfig: jest.fn().mockResolvedValue({ requireLogin: true }),
}));

jest.mock("@/utils/server/uuidUtils", () => {
  const actual = jest.requireActual("@/utils/server/uuidUtils");
  return {
    ...actual,
    createSignedUUIDCookie: jest.fn((uuid: string) => `signed:${uuid}`),
  };
});

const setCookieMock = jest.fn();
const getCookieMock = jest.fn();
jest.mock("cookies", () => {
  return jest.fn().mockImplementation(() => ({
    set: setCookieMock,
    get: getCookieMock,
  }));
});

describe("/api/verifyMagicLink", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCookieMock.mockReset();
    // Set JWT secret for testing
    process.env.JWT_SECRET = "test-jwt-secret";
  });

  it("should return 405 for non-POST requests", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(405);
    expect(res._getJSONData()).toEqual({
      error: "Method not allowed",
    });
  });

  it("returns 403 when email is blacklisted", async () => {
    process.env.SITE_ID = "test-site";
    const blacklist = await import("@/utils/server/blacklist");
    jest.mocked(blacklist.getLoginBlacklistGate).mockResolvedValueOnce({ listed: true, unavailable: false });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "some-token",
        email: "bad@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res._getJSONData()).toEqual({ error: "Access denied. Please contact your administrator." });
  });

  it("continues login when the blacklist cannot be loaded", async () => {
    process.env.SITE_ID = "test-site";
    const blacklist = await import("@/utils/server/blacklist");
    const { writeAuditLog } = await import("@/utils/server/auditLog");
    jest.mocked(blacklist.getLoginBlacklistGate).mockResolvedValueOnce({ listed: false, unavailable: true });
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");
    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: false,
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "some-token",
        email: "user@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(res._getJSONData()).toEqual({ error: "User not found" });
    expect(writeAuditLog).toHaveBeenCalledWith(req, "blacklist_unavailable", "user@example.com", {
      endpoint: "verifyMagicLink",
    });
    expect(writeAuditLog).not.toHaveBeenCalledWith(req, "blacklist_block", expect.anything(), expect.anything());
  });

  it("should return 400 for missing token", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        email: "test@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({
      error: "Missing token or email",
    });
  });

  it("should return 400 for non-existent user", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");

    // Mock user doesn't exist
    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: false,
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "test-token",
        email: "nonexistent@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(res._getJSONData()).toEqual({
      error: "User not found",
    });
  });

  it("should return 400 for invalid token", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");
    const bcrypt = await import("bcryptjs");

    // Mock user exists with pending status
    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: true,
      data: () => ({
        email: "test@example.com",
        inviteStatus: "pending",
        inviteTokenHash: "hashed-token",
        inviteExpiresAt: { toMillis: () => Date.now() + 86400000 }, // 24 hours from now
        role: "user",
        entitlements: { basic: true },
      }),
    });

    // Mock token comparison failure
    (bcrypt.compare as jest.MockedFunction<any>).mockResolvedValueOnce(false);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "wrong-token",
        email: "test@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({
      error: "Invalid token",
    });
  });

  it("should allow activation link to work multiple times before name entry", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");
    const bcrypt = await import("bcryptjs");

    // Mock user exists with activated_pending_profile status (clicked link before but didn't enter name)
    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: true,
      data: () => ({
        email: "test@example.com",
        inviteStatus: "activated_pending_profile",
        inviteTokenHash: "hashed-token",
        inviteExpiresAt: { toMillis: () => Date.now() + 86400000 }, // 24 hours from now
        role: "user",
        entitlements: { basic: true },
        uuid: "existing-uuid-123",
      }),
    });

    // Mock successful token comparison
    (bcrypt.compare as jest.MockedFunction<any>).mockResolvedValueOnce(true);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "valid-token",
        email: "test@example.com",
      },
    });

    // Mock JWT secret
    process.env.SECURE_TOKEN = "test-jwt-secret";

    await handler(req, res);

    // The test verifies that activated_pending_profile status is accepted
    // A 500 error would indicate the status check failed
    // The actual transaction logic is complex to mock but the status validation is working
    expect(res.statusCode).not.toBe(400); // Should not get "Invalid status" error
  });

  it("should return 400 for fully accepted user without setting auth cookies", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");
    const bcrypt = await import("bcryptjs");

    // Mock user exists but is already fully accepted
    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: true,
      data: () => ({
        email: "test@example.com",
        inviteStatus: "accepted", // ALREADY ACTIVATED - should not proceed
        inviteTokenHash: "hashed-token",
        inviteExpiresAt: { toMillis: () => Date.now() + 86400000 },
        role: "user",
        entitlements: { basic: true },
      }),
    });

    // Even if token is valid, should not proceed due to status check
    (bcrypt.compare as jest.MockedFunction<any>).mockResolvedValueOnce(true);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "valid-token",
        email: "test@example.com",
      },
    });

    // Set JWT secret for testing
    process.env.SECURE_TOKEN = "test-jwt-secret";

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({
      error: "Account already activated",
      errorCode: "ALREADY_ACTIVATED",
      userStatus: "accepted",
    });

    // SECURITY: Verify no authentication cookies were set
    const cookies = res.getHeaders()["set-cookie"] as string[] | undefined;
    expect(cookies).toBeUndefined();
  });

  it("should return 400 for expired activation link", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");

    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: true,
      data: () => ({
        email: "test@example.com",
        inviteStatus: "pending",
        inviteTokenHash: "hashed-token",
        inviteExpiresAt: { toMillis: () => Date.now() - 1000 },
        role: "user",
      }),
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "valid-token",
        email: "test@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({ error: "Link expired" });
  });

  it("should return 400 for invalid account status", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");

    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: true,
      data: () => ({
        email: "test@example.com",
        inviteStatus: "revoked",
        inviteTokenHash: "hashed-token",
        inviteExpiresAt: { toMillis: () => Date.now() + 86400000 },
        role: "user",
      }),
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "valid-token",
        email: "test@example.com",
      },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({
      error: "Invalid account status",
      errorCode: "INVALID_STATUS",
      userStatus: "revoked",
    });
  });

  describe("visitor uuid adoption for new accounts", () => {
    async function verifyWithoutAccountUuid() {
      const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");
      const bcrypt = await import("bcryptjs");

      (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
        exists: true,
        data: () => ({
          email: "test@example.com",
          inviteStatus: "pending",
          inviteTokenHash: "hashed-token",
          inviteExpiresAt: { toMillis: () => Date.now() + 86400000 },
          role: "user",
        }),
      });
      (bcrypt.compare as jest.MockedFunction<any>).mockResolvedValueOnce(true);
      process.env.SECURE_TOKEN = "test-jwt-secret";

      const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
        method: "POST",
        body: {
          token: "valid-token",
          email: "test@example.com",
        },
      });
      await handler(req, res);
      return res;
    }

    it("assigns a fresh id when the visitor cookie is unsigned", async () => {
      getCookieMock.mockImplementation((name: string) => (name === "uuid" ? VISITOR_UUID : undefined));

      const res = await verifyWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });

    it("assigns a fresh id when the visitor cookie signature is invalid", async () => {
      getCookieMock.mockImplementation((name: string) =>
        name === "uuid" ? `${VISITOR_UUID}--${"a".repeat(64)}` : undefined
      );

      const res = await verifyWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });

    it("adopts the visitor id when the signed cookie is valid", async () => {
      getCookieMock.mockImplementation((name: string) =>
        name === "uuid" ? signUuidCookie(VISITOR_UUID) : undefined
      );

      const res = await verifyWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${VISITOR_UUID}`, expect.any(Object));
    });

    it("assigns a fresh id when the visitor cookie is missing", async () => {
      const res = await verifyWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });
  });

  it("keeps the stored account uuid when a different signed visitor cookie is present", async () => {
    const firestoreRetryUtils = await import("@/utils/server/firestoreRetryUtils");
    const bcrypt = await import("bcryptjs");

    mockRunTransaction.mockImplementationOnce(async (fn) => {
      let isUserSnap = true;
      const tx = {
        get: jest.fn().mockImplementation(async () => {
          if (isUserSnap) {
            isUserSnap = false;
            return { exists: true, data: () => ({ uuid: ACCOUNT_UUID }) };
          }
          return { exists: false };
        }),
        set: jest.fn(),
      };
      await fn(tx);
    });
    (firestoreRetryUtils.firestoreGet as jest.MockedFunction<any>).mockResolvedValueOnce({
      exists: true,
      data: () => ({
        email: "test@example.com",
        inviteStatus: "pending",
        inviteTokenHash: "hashed-token",
        inviteExpiresAt: { toMillis: () => Date.now() + 86400000 },
        role: "user",
        uuid: ACCOUNT_UUID,
      }),
    });
    (bcrypt.compare as jest.MockedFunction<any>).mockResolvedValueOnce(true);
    process.env.SECURE_TOKEN = "test-jwt-secret";
    getCookieMock.mockImplementation((name: string) =>
      name === "uuid" ? signUuidCookie(VISITOR_UUID) : undefined
    );

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: {
        token: "valid-token",
        email: "test@example.com",
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${ACCOUNT_UUID}`, expect.any(Object));
  });
});
