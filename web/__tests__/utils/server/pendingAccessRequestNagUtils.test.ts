/** @jest-environment node */

import {
  DEFAULT_ACCESS_REQUEST_REMINDER_FIRST_DELAY_HOURS,
  DEFAULT_ACCESS_REQUEST_REMINDER_MAX_COUNT,
  DEFAULT_ACCESS_REQUEST_REMINDER_SECOND_DELAY_HOURS,
  getDueReminderNumber,
  PENDING_NAG_CLAIM_STALE_MS,
  resolveAccessRequestReminderConfig,
  resolveAccessRequestReminderRecipients,
  sendPendingAccessRequestNagEmail,
} from "@/utils/server/pendingAccessRequestNagUtils";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import { sendOutboundEmail } from "@/utils/server/outbound";
import { firestoreGet, firestoreQueryGet } from "@/utils/server/firestoreRetryUtils";
import { db } from "@/services/firebase";

jest.mock("@/services/firebase", () => ({
  db: {
    runTransaction: jest.fn(),
    collection: jest.fn(),
  },
}));
jest.mock("@/utils/server/loadSiteConfig");
jest.mock("@/utils/server/outbound", () => ({
  sendOutboundEmail: jest.fn().mockResolvedValue({ MessageId: "test" }),
}));
jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreGet: jest.fn(),
  firestoreQueryGet: jest.fn(),
}));
jest.mock("@/utils/server/firestoreUtils", () => ({
  getUsersCollectionName: jest.fn().mockReturnValue("test_users"),
}));

const mockLoadSiteConfig = loadSiteConfig as jest.MockedFunction<typeof loadSiteConfig>;
const mockSendOutbound = sendOutboundEmail as jest.MockedFunction<typeof sendOutboundEmail>;
const mockFirestoreGet = firestoreGet as jest.MockedFunction<typeof firestoreGet>;
const mockFirestoreQueryGet = firestoreQueryGet as jest.MockedFunction<typeof firestoreQueryGet>;
const mockDb = db as any;

describe("resolveAccessRequestReminderConfig", () => {
  it("returns defaults when config is missing", () => {
    expect(resolveAccessRequestReminderConfig(undefined)).toEqual({
      firstDelayHours: DEFAULT_ACCESS_REQUEST_REMINDER_FIRST_DELAY_HOURS,
      secondDelayHours: DEFAULT_ACCESS_REQUEST_REMINDER_SECOND_DELAY_HOURS,
      maxCount: DEFAULT_ACCESS_REQUEST_REMINDER_MAX_COUNT,
    });
  });

  it("applies site config overrides", () => {
    expect(
      resolveAccessRequestReminderConfig({
        accessRequestReminders: { firstDelayHours: 12, secondDelayHours: 36, maxCount: 1 },
      })
    ).toEqual({
      firstDelayHours: 12,
      secondDelayHours: 36,
      maxCount: 1,
    });
  });

  it("does not let second delay fall before first delay", () => {
    const config = resolveAccessRequestReminderConfig({
      accessRequestReminders: { firstDelayHours: 48, secondDelayHours: 12 },
    });
    expect(config.secondDelayHours).toBe(48);
  });
});

describe("getDueReminderNumber", () => {
  const hourMs = 60 * 60 * 1000;
  const now = Date.UTC(2026, 6, 26, 12, 0, 0);
  const defaults = resolveAccessRequestReminderConfig(undefined);

  it("returns 1 at 24 hours with no prior nag", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 24 * hourMs),
        config: defaults,
        now,
      })
    ).toBe(1);
  });

  it("returns null before the first delay", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 23 * hourMs),
        config: defaults,
        now,
      })
    ).toBeNull();
  });

  it("returns 2 at 72 hours after reminder 1 (nagCount history)", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 72 * hourMs),
        nagCount: 1,
        config: defaults,
        now,
      })
    ).toBe(2);
  });

  it("returns 1 at 72 hours when nothing was sent yet so the cron sends one reminder per run", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 72 * hourMs),
        nagCount: 0,
        config: defaults,
        now,
      })
    ).toBe(1);
  });

  it("returns null after max reminders", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 10 * 24 * hourMs),
        nagCount: 2,
        config: defaults,
        now,
      })
    ).toBeNull();
  });

  it("treats old unlimited nag counts as finished history", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 20 * 24 * hourMs),
        nagCount: 5,
        config: defaults,
        now,
      })
    ).toBeNull();
  });

  it("blocks while a claim for the next reminder is in flight", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 24 * hourMs),
        nagCount: 0,
        pendingNagReminder: 1,
        pendingNagClaimedAt: new Date(now - 60 * 1000),
        config: defaults,
        now,
      })
    ).toBeNull();
  });

  it("keeps the claim lease longer than the daily cron interval", () => {
    expect(PENDING_NAG_CLAIM_STALE_MS).toBeGreaterThan(24 * 60 * 60 * 1000);
  });

  it("reclaims a stale in-flight claim", () => {
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 24 * hourMs),
        nagCount: 0,
        pendingNagReminder: 1,
        pendingNagClaimedAt: new Date(now - PENDING_NAG_CLAIM_STALE_MS - 1000),
        config: defaults,
        now,
      })
    ).toBe(1);
  });

  it("uses config delay overrides", () => {
    const config = resolveAccessRequestReminderConfig({
      accessRequestReminders: { firstDelayHours: 12, secondDelayHours: 36, maxCount: 2 },
    });
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 12 * hourMs),
        config,
        now,
      })
    ).toBe(1);
    expect(
      getDueReminderNumber({
        createdAt: new Date(now - 36 * hourMs),
        nagCount: 1,
        config,
        now,
      })
    ).toBe(2);
  });
});

describe("sendPendingAccessRequestNagEmail", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_BASE_URL: "https://example.com",
      CONTACT_EMAIL: "noreply@example.com",
      SITE_ID: "test-site",
    };
    mockLoadSiteConfig.mockResolvedValue({
      shortname: "Test Site",
      name: "Test Site",
    } as any);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("sends reminder 1 to the admin without a final-reminder line", async () => {
    await sendPendingAccessRequestNagEmail({
      requesterEmail: "user@example.com",
      requesterName: "Test User",
      adminEmail: "admin@example.com",
      adminName: "Admin Person",
      requestId: "req_1",
      daysPending: 1,
      reminderNumber: 1,
      toEmails: ["admin@example.com"],
      ccEmails: [],
      adminIsApprover: true,
    });

    expect(mockSendOutbound).toHaveBeenCalledTimes(1);
    const params = mockSendOutbound.mock.calls[0][0] as any;
    expect(params.Destination.ToAddresses).toEqual(["admin@example.com"]);
    expect(params.Destination.CcAddresses).toBeUndefined();
    const text = params.Message.Body.Text.Data as string;
    expect(text).toContain("This is a reminder");
    expect(text).not.toContain("final reminder");
    expect(text).not.toContain("copied");
  });

  it("sends reminder 2 with superuser CC and final wording", async () => {
    await sendPendingAccessRequestNagEmail({
      requesterEmail: "user@example.com",
      requesterName: "Test User",
      adminEmail: "admin@example.com",
      adminName: "Admin Person",
      requestId: "req_2",
      daysPending: 3,
      reminderNumber: 2,
      toEmails: ["admin@example.com"],
      ccEmails: ["super@example.com"],
      adminIsApprover: true,
    });

    const params = mockSendOutbound.mock.calls[0][0] as any;
    expect(params.Destination.ToAddresses).toEqual(["admin@example.com"]);
    expect(params.Destination.CcAddresses).toEqual(["super@example.com"]);
    const text = params.Message.Body.Text.Data as string;
    expect(text).toContain("This is the final reminder");
    expect(text).toContain("Superusers for this site are copied on this email.");
  });

  it("sends reminder 2 to superusers only when the assigned admin is not an approver", async () => {
    await sendPendingAccessRequestNagEmail({
      requesterEmail: "user@example.com",
      requesterName: "Test User",
      adminEmail: "admin@example.com",
      adminName: "Admin Person",
      requestId: "req_3",
      daysPending: 3,
      reminderNumber: 2,
      toEmails: ["super@example.com"],
      ccEmails: [],
      adminIsApprover: false,
    });

    const params = mockSendOutbound.mock.calls[0][0] as any;
    expect(params.Destination.ToAddresses).toEqual(["super@example.com"]);
    expect(params.Destination.CcAddresses).toBeUndefined();
    const text = params.Message.Body.Text.Data as string;
    expect(text).toContain("This is the final reminder");
    expect(text).toContain("The assigned admin is no longer an approver.");
    expect(text).toContain("Superusers for this site receive this email.");
  });

  it("states that the requester does not know the admin without hedge words", async () => {
    await sendPendingAccessRequestNagEmail({
      requesterEmail: "user@example.com",
      requesterName: "Test User",
      adminEmail: "admin@example.com",
      adminName: "Admin Person",
      requestId: "req_4",
      daysPending: 1,
      reminderNumber: 1,
      toEmails: ["admin@example.com"],
      ccEmails: [],
      adminIsApprover: true,
      knowsAdmin: false,
    });

    const params = mockSendOutbound.mock.calls[0][0] as any;
    const text = params.Message.Body.Text.Data as string;
    expect(text).toContain("The requester indicated that they do not know you personally.");
    expect(text).not.toMatch(/\bmay\b|\bmight\b|\bcould\b|\bwould\b/i);
  });
});

describe("resolveAccessRequestReminderRecipients", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.collection = jest.fn().mockReturnValue({
      doc: jest.fn().mockReturnValue({ id: "admin@example.com" }),
      where: jest.fn().mockReturnThis(),
    });
  });

  it("returns the assigned admin only for reminder 1", async () => {
    const result = await resolveAccessRequestReminderRecipients({
      reminderNumber: 1,
      adminEmail: "admin@example.com",
    });
    expect(result).toEqual({
      toEmails: ["admin@example.com"],
      ccEmails: [],
      adminIsApprover: true,
    });
    expect(mockFirestoreGet).not.toHaveBeenCalled();
  });

  it("copies superusers on reminder 2 when the admin is still an approver", async () => {
    mockFirestoreGet.mockResolvedValue({
      exists: true,
      data: () => ({ isApprover: true, role: "admin" }),
    } as any);
    mockFirestoreQueryGet.mockResolvedValue({
      docs: [{ id: "super@example.com", data: () => ({ inviteStatus: "accepted" }) }],
    } as any);

    const result = await resolveAccessRequestReminderRecipients({
      reminderNumber: 2,
      adminEmail: "admin@example.com",
    });
    expect(result).toEqual({
      toEmails: ["admin@example.com"],
      ccEmails: ["super@example.com"],
      adminIsApprover: true,
    });
  });

  it("sends reminder 2 to superusers only when the admin is no longer an approver", async () => {
    mockFirestoreGet.mockResolvedValue({
      exists: true,
      data: () => ({ isApprover: false, role: "user" }),
    } as any);
    mockFirestoreQueryGet.mockResolvedValue({
      docs: [{ id: "super@example.com", data: () => ({ inviteStatus: "accepted" }) }],
    } as any);

    const result = await resolveAccessRequestReminderRecipients({
      reminderNumber: 2,
      adminEmail: "admin@example.com",
    });
    expect(result).toEqual({
      toEmails: ["super@example.com"],
      ccEmails: [],
      adminIsApprover: false,
    });
  });
});

