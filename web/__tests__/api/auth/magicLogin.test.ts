import crypto from "crypto";
import { createMocks } from "node-mocks-http";
import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/auth/magicLogin";

const FRESH_UUID = "00000000-0000-4000-8000-000000000000";
const VISITOR_UUID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ACCOUNT_UUID = "11111111-1111-1111-1111-111111111111";

function signUuidCookie(uuid: string): string {
  const secretKey = crypto.createHash("sha256").update(process.env.SECRET_KEY as string).digest();
  return `${uuid}--${crypto.createHmac("sha256", secretKey).update(uuid).digest("hex")}`;
}

jest.mock("@/services/firebase", () => ({
  db: {
    collection: jest.fn(() => ({
      doc: jest.fn(() => ({})),
    })),
    runTransaction: jest.fn(async (fn) => {
      const tx = {
        get: jest.fn().mockResolvedValue({
          exists: true,
          data: () => ({ uuid: "11111111-1111-1111-1111-111111111111" }),
        }),
        set: jest.fn(),
      };
      await fn(tx);
    }),
  },
}));

jest.mock("@/utils/server/apiMiddleware", () => ({
  withApiMiddleware: jest.fn((h) => h),
}));

jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreGet: jest.fn(),
}));

jest.mock("@/utils/server/firestoreUtils", () => ({
  getUsersCollectionName: jest.fn(() => "users"),
}));

jest.mock("@/utils/server/blacklist", () => ({
  isEmailBlacklisted: jest.fn().mockResolvedValue(false),
  isLoginBlockedByBlacklist: jest.fn().mockResolvedValue(false),
  getLoginBlacklistGate: jest.fn().mockResolvedValue({ listed: false, unavailable: false }),
}));

jest.mock("@/utils/server/auditLog", () => ({
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/server/uuidUtils", () => {
  const actual = jest.requireActual("@/utils/server/uuidUtils");
  return {
    ...actual,
    createSignedUUIDCookie: jest.fn((uuid: string) => `signed:${uuid}`),
  };
});

jest.mock("@/utils/env", () => ({
  isDevelopment: jest.fn().mockReturnValue(true),
}));

jest.mock("bcryptjs", () => ({
  compare: jest.fn(),
}));

jest.mock("jsonwebtoken", () => ({
  sign: jest.fn().mockReturnValue("mock-jwt-token"),
}));

const setCookieMock = jest.fn();
const getCookieMock = jest.fn();
jest.mock("cookies", () => {
  return jest.fn().mockImplementation(() => ({
    set: setCookieMock,
    get: getCookieMock,
  }));
});

jest.mock("firebase-admin", () => ({
  firestore: {
    Timestamp: {
      now: jest.fn(() => ({ seconds: 1, nanoseconds: 0 })),
    },
    FieldValue: {
      delete: jest.fn(() => "__DELETE_LOGIN_TOKEN__"),
    },
  },
}));

import { firestoreGet } from "@/utils/server/firestoreRetryUtils";
import bcrypt from "bcryptjs";

const mockFirestoreGet = firestoreGet as jest.MockedFunction<typeof firestoreGet>;

describe("/api/auth/magicLogin", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCookieMock.mockReset();
    process.env.SECURE_TOKEN = "test-secret";
  });

  it("returns 405 for GET and does not consume the token", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
      query: { token: "login-token", email: "user@example.com" },
      body: { token: "login-token", email: "user@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(405);
    expect(mockFirestoreGet).not.toHaveBeenCalled();
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });

  it("returns 403 when email is blacklisted", async () => {
    process.env.SITE_ID = "test-site";
    const blacklist = await import("@/utils/server/blacklist");
    jest.mocked(blacklist.getLoginBlacklistGate).mockResolvedValueOnce({ listed: true, unavailable: false });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "t", email: "bad@example.com" },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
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
        loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
        loginTokenHash: "hash",
        role: "user",
        uuid: "11111111-1111-1111-1111-111111111111",
      }),
    } as any);
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "valid-token", email: "user@example.com" },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toEqual({ message: "ok" });
    expect(writeAuditLog).toHaveBeenCalledWith(req, "blacklist_unavailable", "user@example.com", {
      endpoint: "magicLogin",
    });
    expect(writeAuditLog).not.toHaveBeenCalledWith(req, "blacklist_block", expect.anything(), expect.anything());
  });

  it("returns 400 when token or email missing", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { email: "user@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({ error: "Missing token or email", errorCode: "MISSING_PARAMS" });
  });

  it("returns 404 when user not found", async () => {
    mockFirestoreGet.mockResolvedValueOnce({ exists: false } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "token", email: "missing@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(404);
  });

  it("returns 400 when account not activated", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ inviteStatus: "pending" }),
    } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "token", email: "pending@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res._getJSONData().error).toBe("Account not activated");
  });

  it("returns 400 when link expired", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        loginTokenExpiresAt: { toMillis: () => Date.now() - 1000 },
        loginTokenHash: "hash",
      }),
    } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "token", email: "user@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({ error: "Link expired", errorCode: "EXPIRED" });
  });

  it("returns 400 USED when the token was already consumed", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
      }),
    } as any);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "token", email: "user@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({ error: "Link already used", errorCode: "USED" });
  });

  it("returns 400 when token is invalid", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
        loginTokenHash: "hash",
      }),
    } as any);
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(false as never);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "wrong", email: "user@example.com" },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res._getJSONData()).toEqual({ error: "Link already used", errorCode: "USED" });
  });

  it("returns 200 on successful magic login", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
        loginTokenHash: "hash",
        role: "user",
        uuid: "11111111-1111-1111-1111-111111111111",
      }),
    } as any);
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "valid-token", email: "user@example.com" },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toEqual({ message: "ok" });
    expect(setCookieMock).toHaveBeenCalledWith("authToken", "mock-jwt-token", expect.any(Object));
    expect(setCookieMock).toHaveBeenCalledWith("uuid", expect.any(String), expect.any(Object));
    expect(setCookieMock).toHaveBeenCalledWith("hasSession", "1", expect.any(Object));
  });

  it("consumes the login token only on POST success", async () => {
    const { db } = jest.requireMock("@/services/firebase") as {
      db: { runTransaction: jest.Mock };
    };
    const txSet = jest.fn();
    db.runTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<void>) => {
      const tx = {
        get: jest.fn().mockResolvedValue({
          exists: true,
          data: () => ({ uuid: ACCOUNT_UUID }),
        }),
        set: txSet,
      };
      await fn(tx);
    });
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
        loginTokenHash: "hash",
        role: "user",
        uuid: ACCOUNT_UUID,
      }),
    } as any);
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "valid-token", email: "user@example.com" },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(txSet).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        loginTokenHash: "__DELETE_LOGIN_TOKEN__",
        loginTokenExpiresAt: "__DELETE_LOGIN_TOKEN__",
      }),
      { merge: true }
    );
  });

  describe("visitor uuid adoption for new accounts", () => {
    const { db } = jest.requireMock("@/services/firebase") as {
      db: { runTransaction: jest.Mock };
    };

    function mockTransactionWithoutAccountUuid() {
      db.runTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<void>) => {
        let isUserSnap = true;
        const tx = {
          get: jest.fn().mockImplementation(async () => {
            if (isUserSnap) {
              isUserSnap = false;
              return {
                exists: true,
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

    async function magicLoginWithoutAccountUuid() {
      mockFirestoreGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({
          inviteStatus: "accepted",
          loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
          loginTokenHash: "hash",
          role: "user",
        }),
      } as any);
      jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
      mockTransactionWithoutAccountUuid();

      const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
        method: "POST",
        body: { token: "valid-token", email: "user@example.com" },
      });
      await handler(req, res);
      return res;
    }

    it("assigns a fresh id when the visitor cookie is unsigned", async () => {
      getCookieMock.mockImplementation((name: string) => (name === "uuid" ? VISITOR_UUID : undefined));

      const res = await magicLoginWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });

    it("assigns a fresh id when the visitor cookie signature is invalid", async () => {
      getCookieMock.mockImplementation((name: string) =>
        name === "uuid" ? `${VISITOR_UUID}--${"a".repeat(64)}` : undefined
      );

      const res = await magicLoginWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });

    it("adopts the visitor id when the signed cookie is valid", async () => {
      getCookieMock.mockImplementation((name: string) =>
        name === "uuid" ? signUuidCookie(VISITOR_UUID) : undefined
      );

      const res = await magicLoginWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${VISITOR_UUID}`, expect.any(Object));
    });

    it("assigns a fresh id when the visitor cookie is missing", async () => {
      const res = await magicLoginWithoutAccountUuid();

      expect(res.statusCode).toBe(200);
      expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${FRESH_UUID}`, expect.any(Object));
    });
  });

  it("keeps the stored account uuid when a different signed visitor cookie is present", async () => {
    mockFirestoreGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        inviteStatus: "accepted",
        loginTokenExpiresAt: { toMillis: () => Date.now() + 3600000 },
        loginTokenHash: "hash",
        role: "user",
        uuid: ACCOUNT_UUID,
      }),
    } as any);
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
    getCookieMock.mockImplementation((name: string) =>
      name === "uuid" ? signUuidCookie(VISITOR_UUID) : undefined
    );

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
      body: { token: "valid-token", email: "user@example.com" },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(setCookieMock).toHaveBeenCalledWith("uuid", `signed:${ACCOUNT_UUID}`, expect.any(Object));
  });
});
