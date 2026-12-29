/** @jest-environment node */

import { createMocks } from "node-mocks-http";
import handler from "@/pages/api/cron/nagPendingAccessRequests";
import { db } from "@/services/firebase";
import { firestoreQueryGet, firestoreSet } from "@/utils/server/firestoreRetryUtils";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import {
  sendPendingAccessRequestNagEmail,
  resolveAccessRequestReminderRecipients,
} from "@/utils/server/pendingAccessRequestNagUtils";

jest.mock("@/services/firebase");
jest.mock("@/utils/server/firestoreRetryUtils");
jest.mock("@/utils/server/loadSiteConfig");
jest.mock("@/utils/server/pendingAccessRequestNagUtils", () => {
  const actual = jest.requireActual("@/utils/server/pendingAccessRequestNagUtils");
  return {
    ...actual,
    sendPendingAccessRequestNagEmail: jest.fn().mockResolvedValue(undefined),
    resolveAccessRequestReminderRecipients: jest.fn(),
  };
});
jest.mock("@/utils/server/cronAuthUtils", () => ({
  withJwtOrCronAuth: jest.fn((h) => h),
}));
jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
}));
jest.mock("@/utils/server/errorSanitization", () => ({
  getSafeErrorMessage: jest.fn((error, fallback) => fallback || error?.message || "Error"),
}));
jest.mock("@/utils/server/firestoreIndexErrorHandler", () => ({
  analyzeFirestoreError: jest.fn(() => ({ isIndexError: false })),
  notifyOpsOfIndexError: jest.fn(),
}));
jest.mock("firebase-admin", () => {
  const mockTimestamp = {
    now: jest.fn(() => ({
      seconds: Math.floor(Date.now() / 1000),
      nanoseconds: 0,
      toDate: () => new Date(),
      toMillis: () => Date.now(),
    })),
    fromMillis: jest.fn((ms: number) => ({
      seconds: Math.floor(ms / 1000),
      nanoseconds: 0,
      toDate: () => new Date(ms),
      toMillis: () => ms,
    })),
  };
  const mockFieldValue = {
    delete: jest.fn(() => ({ _delete: true })),
  };
  const firestoreFn = jest.fn(() => ({
    collection: jest.fn(),
    batch: jest.fn(),
  }));
  (firestoreFn as any).Timestamp = mockTimestamp;
  (firestoreFn as any).FieldValue = mockFieldValue;
  return {
    apps: [{}],
    firestore: firestoreFn,
    credential: { cert: jest.fn() },
    initializeApp: jest.fn(),
  };
});

const mockDb = db as any;
const mockFirestoreQueryGet = firestoreQueryGet as jest.MockedFunction<typeof firestoreQueryGet>;
const mockFirestoreSet = firestoreSet as jest.MockedFunction<typeof firestoreSet>;
const mockLoadSiteConfig = loadSiteConfig as jest.MockedFunction<typeof loadSiteConfig>;
const mockSendNag = sendPendingAccessRequestNagEmail as jest.MockedFunction<typeof sendPendingAccessRequestNagEmail>;
const mockResolveRecipients = resolveAccessRequestReminderRecipients as jest.MockedFunction<
  typeof resolveAccessRequestReminderRecipients
>;

function ts(ms: number) {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
    toDate: () => new Date(ms),
    toMillis: () => ms,
  };
}

function applyUpdate(target: Record<string, unknown>, data: Record<string, unknown>) {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && (value as { _delete?: boolean })._delete) {
      delete target[key];
    } else {
      target[key] = value;
    }
  }
}

describe("/api/cron/nagPendingAccessRequests", () => {
  const originalEnv = process.env;
  const hourMs = 60 * 60 * 1000;
  let liveDoc: Record<string, unknown>;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: "development",
      SITE_ID: "test-site",
      NEXT_PUBLIC_BASE_URL: "https://example.com",
    };

    mockLoadSiteConfig.mockResolvedValue({
      siteId: "test-site",
      requireLogin: true,
      shortname: "Test Site",
      name: "Test Site",
    } as any);

    mockResolveRecipients.mockResolvedValue({
      toEmails: ["admin@example.com"],
      ccEmails: [],
      adminIsApprover: true,
    });

    liveDoc = {};
    mockDb.collection = jest.fn().mockReturnValue({
      where: jest.fn().mockReturnThis(),
    });
    mockDb.runTransaction = jest.fn().mockImplementation(async (callback: any) => {
      const mockTransaction = {
        get: jest.fn().mockResolvedValue({
          exists: true,
          data: () => ({ ...liveDoc }),
        }),
        update: jest.fn((_ref: unknown, data: Record<string, unknown>) => {
          applyUpdate(liveDoc, data);
        }),
      };
      return callback(mockTransaction);
    });
    mockFirestoreQueryGet.mockResolvedValue({ docs: [] } as any);
    mockFirestoreSet.mockImplementation(async (_ref: any, data: any) => {
      applyUpdate(liveDoc, data);
      return undefined as any;
    });
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  function pendingDoc(overrides: Record<string, unknown> = {}) {
    const createdAtMs = Date.now() - 25 * hourMs;
    const data = {
      requestId: "req_1",
      requesterEmail: "user@example.com",
      requesterName: "Test User",
      adminEmail: "admin@example.com",
      adminName: "Admin Person",
      status: "pending",
      createdAt: ts(createdAtMs),
      ...overrides,
    };
    liveDoc = { ...data };
    return {
      id: "req_1",
      ref: { id: "req_1" },
      data: () => ({ ...data }),
    };
  }

  it("skips sites that do not require login", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      siteId: "test-public",
      requireLogin: false,
    } as any);

    const { req, res } = createMocks({ method: "POST" });
    await handler(req as any, res as any);

    expect(res._getStatusCode()).toBe(200);
    expect(res._getJSONData()).toMatchObject({
      processed: 0,
      sent: 0,
      errors: 0,
    });
    expect(mockFirestoreQueryGet).not.toHaveBeenCalled();
  });

  it("sends reminder 1 at 24 hours to the admin only", async () => {
    mockFirestoreQueryGet.mockResolvedValue({ docs: [pendingDoc()] } as any);

    const { req, res } = createMocks({ method: "POST" });
    await handler(req as any, res as any);

    expect(res._getJSONData()).toMatchObject({ processed: 1, sent: 1, skipped: 0, errors: 0 });
    expect(mockSendNag).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "req_1",
        reminderNumber: 1,
        toEmails: ["admin@example.com"],
        ccEmails: [],
      })
    );
    expect(liveDoc.nagCount).toBe(1);
  });

  it("sends reminder 2 at 72 hours with superuser CC", async () => {
    mockResolveRecipients.mockResolvedValue({
      toEmails: ["admin@example.com"],
      ccEmails: ["super@example.com"],
      adminIsApprover: true,
    });
    mockFirestoreQueryGet.mockResolvedValue({
      docs: [pendingDoc({ createdAt: ts(Date.now() - 73 * hourMs), nagCount: 1 })],
    } as any);

    const { req, res } = createMocks({ method: "POST" });
    await handler(req as any, res as any);

    expect(res._getJSONData()).toMatchObject({ sent: 1 });
    expect(mockSendNag).toHaveBeenCalledWith(
      expect.objectContaining({
        reminderNumber: 2,
        toEmails: ["admin@example.com"],
        ccEmails: ["super@example.com"],
        adminIsApprover: true,
      })
    );
    expect(liveDoc.nagCount).toBe(2);
  });

  it("stops after max reminders", async () => {
    mockFirestoreQueryGet.mockResolvedValue({
      docs: [pendingDoc({ createdAt: ts(Date.now() - 20 * 24 * hourMs), nagCount: 2 })],
    } as any);

    const { req, res } = createMocks({ method: "POST" });
    await handler(req as any, res as any);

    expect(res._getJSONData()).toMatchObject({ processed: 1, sent: 0, skipped: 1 });
    expect(mockSendNag).not.toHaveBeenCalled();
  });

  it("sends reminder 2 to superusers only when the assigned admin is no longer an approver", async () => {
    mockResolveRecipients.mockResolvedValue({
      toEmails: ["super@example.com"],
      ccEmails: [],
      adminIsApprover: false,
    });
    mockFirestoreQueryGet.mockResolvedValue({
      docs: [pendingDoc({ createdAt: ts(Date.now() - 73 * hourMs), nagCount: 1 })],
    } as any);

    const { req, res } = createMocks({ method: "POST" });
    await handler(req as any, res as any);

    expect(mockSendNag).toHaveBeenCalledWith(
      expect.objectContaining({
        reminderNumber: 2,
        toEmails: ["super@example.com"],
        ccEmails: [],
        adminIsApprover: false,
      })
    );
  });

  it("uses site config delay overrides", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      siteId: "test-site",
      requireLogin: true,
      accessRequestReminders: { firstDelayHours: 12, secondDelayHours: 36, maxCount: 2 },
    } as any);
    mockFirestoreQueryGet.mockResolvedValue({
      docs: [pendingDoc({ createdAt: ts(Date.now() - 12 * hourMs) })],
    } as any);

    const { req, res } = createMocks({ method: "POST" });
    await handler(req as any, res as any);

    expect(res._getJSONData()).toMatchObject({ sent: 1 });
    expect(mockSendNag).toHaveBeenCalledWith(expect.objectContaining({ reminderNumber: 1 }));
  });

  it("does not double-send when overlapping runs claim the same reminder", async () => {
    mockFirestoreQueryGet.mockResolvedValue({ docs: [pendingDoc()] } as any);

    const { req: req1, res: res1 } = createMocks({ method: "POST" });
    const { req: req2, res: res2 } = createMocks({ method: "POST" });
    await handler(req1 as any, res1 as any);
    await handler(req2 as any, res2 as any);

    expect(mockSendNag).toHaveBeenCalledTimes(1);
    expect(res1._getJSONData().sent).toBe(1);
    expect(res2._getJSONData().sent).toBe(0);
  });

  it("releases the claim after a failed send so the next run can retry", async () => {
    mockSendNag.mockRejectedValueOnce(new Error("SES down"));
    mockFirestoreQueryGet.mockResolvedValue({ docs: [pendingDoc()] } as any);

    const { req: req1, res: res1 } = createMocks({ method: "POST" });
    await handler(req1 as any, res1 as any);

    expect(res1._getJSONData()).toMatchObject({ sent: 0, errors: 1 });
    expect(liveDoc.nagCount).toBeUndefined();
    expect(liveDoc.pendingNagReminder).toBeUndefined();

    mockSendNag.mockResolvedValueOnce(undefined);
    mockFirestoreQueryGet.mockResolvedValue({ docs: [pendingDoc()] } as any);

    const { req: req2, res: res2 } = createMocks({ method: "POST" });
    await handler(req2 as any, res2 as any);

    expect(res2._getJSONData()).toMatchObject({ sent: 1, errors: 0 });
    expect(liveDoc.nagCount).toBe(1);
  });

  it("retries a failed success write after send and does not send again", async () => {
    mockFirestoreQueryGet.mockResolvedValue({ docs: [pendingDoc()] } as any);
    mockFirestoreSet.mockImplementation(async (_ref: any, data: any) => {
      if (Object.prototype.hasOwnProperty.call(data, "nagCount") && mockFirestoreSet.mock.calls.length === 1) {
        throw new Error("success write failed");
      }
      applyUpdate(liveDoc, data);
      return undefined as any;
    });

    const { req: req1, res: res1 } = createMocks({ method: "POST" });
    await handler(req1 as any, res1 as any);

    expect(res1._getJSONData()).toMatchObject({ sent: 1, errors: 0 });
    expect(mockSendNag).toHaveBeenCalledTimes(1);
    expect(liveDoc.nagCount).toBe(1);
    expect(mockFirestoreSet.mock.calls.length).toBeGreaterThanOrEqual(2);

    mockFirestoreQueryGet.mockResolvedValue({ docs: [pendingDoc({ nagCount: 1 })] } as any);
    mockFirestoreSet.mockImplementation(async (_ref: any, data: any) => {
      applyUpdate(liveDoc, data);
      return undefined as any;
    });

    const { req: req2, res: res2 } = createMocks({ method: "POST" });
    await handler(req2 as any, res2 as any);

    expect(res2._getJSONData()).toMatchObject({ sent: 0 });
    expect(mockSendNag).toHaveBeenCalledTimes(1);
  });
});
