/**
 * Utilities for admin pending-access-request reminder emails.
 *
 * Schedule (site config `accessRequestReminders`, with defaults):
 * - Reminder 1 at 24 hours after createdAt, to the assigned admin.
 * - Reminder 2 at 72 hours after createdAt, to the assigned admin, CC site superusers.
 * - Then stop. Max 2 reminders.
 *
 * Existing `nagCount` / `lastNaggedAt` on a request are reminder history. nagCount 1 means
 * reminder 1 already went out (including nags from the old 3-day loop). nagCount >= maxCount
 * means the job must not send again.
 *
 * Idempotency: claim reminder N on the request doc in a Firestore transaction, send, then
 * persist nagCount. On send failure, release the claim so the next run can retry. A stale
 * claim older than PENDING_NAG_CLAIM_STALE_MS (longer than the daily vercel.json cron) is
 * treated as abandoned and can be reclaimed.
 */

import firebase from "firebase-admin";
import { createEmailParams } from "@/utils/server/emailTemplates";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import { getTimestampMillis, hoursSince } from "@/utils/server/dateUtils";
import { unescapeName } from "@/utils/shared/nameUtils";
import { sendOutboundEmail } from "@/utils/server/outbound";
import { db } from "@/services/firebase";
import { getUsersCollectionName } from "@/utils/server/firestoreUtils";
import { firestoreGet, firestoreQueryGet } from "@/utils/server/firestoreRetryUtils";
import type { SiteConfig } from "@/types/siteConfig";

export const DEFAULT_ACCESS_REQUEST_REMINDER_FIRST_DELAY_HOURS = 24;
export const DEFAULT_ACCESS_REQUEST_REMINDER_SECOND_DELAY_HOURS = 72;
export const DEFAULT_ACCESS_REQUEST_REMINDER_MAX_COUNT = 2;
/** Longer than the daily `/api/cron/nagPendingAccessRequests` schedule in vercel.json. */
export const PENDING_NAG_CLAIM_STALE_MS = 25 * 60 * 60 * 1000;
export const PENDING_NAG_SUCCESS_WRITE_ATTEMPTS = 3;

export interface AccessRequestReminderConfig {
  firstDelayHours: number;
  secondDelayHours: number;
  maxCount: number;
}

export interface PendingAccessRequestReminderFields {
  createdAt?: firebase.firestore.Timestamp | Date | null;
  nagCount?: number;
  pendingNagReminder?: number;
  pendingNagClaimedAt?: firebase.firestore.Timestamp | Date | null;
  status?: string;
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.floor(value);
  if (rounded < 1) {
    return fallback;
  }
  return Math.min(rounded, max);
}

export function resolveAccessRequestReminderConfig(
  siteConfig: Pick<SiteConfig, "accessRequestReminders"> | null | undefined
): AccessRequestReminderConfig {
  const raw = siteConfig?.accessRequestReminders;
  const firstDelayHours = positiveNumber(
    raw?.firstDelayHours,
    DEFAULT_ACCESS_REQUEST_REMINDER_FIRST_DELAY_HOURS
  );
  const secondDelayHours = Math.max(
    positiveNumber(raw?.secondDelayHours, DEFAULT_ACCESS_REQUEST_REMINDER_SECOND_DELAY_HOURS),
    firstDelayHours
  );
  const maxCount = positiveInt(
    raw?.maxCount,
    DEFAULT_ACCESS_REQUEST_REMINDER_MAX_COUNT,
    DEFAULT_ACCESS_REQUEST_REMINDER_MAX_COUNT
  );
  return { firstDelayHours, secondDelayHours, maxCount };
}

export function delayHoursForReminder(reminderNumber: number, config: AccessRequestReminderConfig): number {
  return reminderNumber <= 1 ? config.firstDelayHours : config.secondDelayHours;
}

export function sentReminderCount(nagCount: unknown): number {
  return typeof nagCount === "number" && Number.isFinite(nagCount) && nagCount > 0 ? Math.floor(nagCount) : 0;
}

function hasActiveClaim(
  pendingNagReminder: unknown,
  pendingNagClaimedAt: firebase.firestore.Timestamp | Date | null | undefined,
  reminderNumber: number,
  now: number,
  staleClaimMs: number
): boolean {
  if (pendingNagReminder !== reminderNumber) {
    return false;
  }
  const claimedMs = getTimestampMillis(pendingNagClaimedAt);
  if (claimedMs === null) {
    return false;
  }
  return now - claimedMs < staleClaimMs;
}

/**
 * Returns the next reminder number that is due, or null if none.
 * Uses nagCount as already-sent history. An in-flight claim for that number blocks until stale.
 */
export function getDueReminderNumber(input: {
  createdAt: firebase.firestore.Timestamp | Date | null | undefined;
  nagCount?: number;
  pendingNagReminder?: number;
  pendingNagClaimedAt?: firebase.firestore.Timestamp | Date | null;
  config: AccessRequestReminderConfig;
  now?: number;
  staleClaimMs?: number;
}): number | null {
  const now = input.now ?? Date.now();
  const staleClaimMs = input.staleClaimMs ?? PENDING_NAG_CLAIM_STALE_MS;
  const sent = sentReminderCount(input.nagCount);
  if (sent >= input.config.maxCount) {
    return null;
  }

  const next = sent + 1;
  if (next > input.config.maxCount) {
    return null;
  }

  if (
    hasActiveClaim(input.pendingNagReminder, input.pendingNagClaimedAt, next, now, staleClaimMs)
  ) {
    return null;
  }

  const elapsedHours = hoursSince(input.createdAt, now);
  if (elapsedHours < delayHoursForReminder(next, input.config)) {
    return null;
  }

  return next;
}

export function reminderSuccessFields(reminderNumber: number): Record<string, unknown> {
  return {
    nagCount: reminderNumber,
    lastNaggedAt: firebase.firestore.Timestamp.now(),
    pendingNagReminder: firebase.firestore.FieldValue.delete(),
    pendingNagClaimedAt: firebase.firestore.FieldValue.delete(),
  };
}

export function reminderReleaseFields(): Record<string, unknown> {
  return {
    pendingNagReminder: firebase.firestore.FieldValue.delete(),
    pendingNagClaimedAt: firebase.firestore.FieldValue.delete(),
  };
}

export async function claimAccessRequestReminder(
  docRef: FirebaseFirestore.DocumentReference,
  reminderNumber: number,
  config: AccessRequestReminderConfig,
  nowMs?: number
): Promise<{ claimed: boolean; reason: string }> {
  if (!db) {
    return { claimed: false, reason: "no_db" };
  }

  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(docRef);
    if (!snap.exists) {
      return { claimed: false, reason: "not_found" };
    }

    const data = snap.data() as PendingAccessRequestReminderFields;
    if (data.status && data.status !== "pending") {
      return { claimed: false, reason: "not_pending" };
    }

    const due = getDueReminderNumber({
      createdAt: data.createdAt,
      nagCount: data.nagCount,
      pendingNagReminder: data.pendingNagReminder,
      pendingNagClaimedAt: data.pendingNagClaimedAt,
      config,
      now: nowMs,
    });
    if (due !== reminderNumber) {
      return { claimed: false, reason: "not_due" };
    }

    transaction.update(docRef, {
      pendingNagReminder: reminderNumber,
      pendingNagClaimedAt: firebase.firestore.Timestamp.now(),
    });
    return { claimed: true, reason: "claimed" };
  });
}

export async function isAssignedAdminStillApprover(adminEmail: string): Promise<boolean> {
  if (!db || !adminEmail) {
    return false;
  }

  const usersCol = getUsersCollectionName();
  const snap = await firestoreGet(
    db.collection(usersCol).doc(adminEmail.toLowerCase()),
    "get assigned admin for access request reminder",
    "pending access request reminder"
  );
  if (!snap.exists) {
    return false;
  }

  const data = snap.data() as { isApprover?: boolean; role?: string } | undefined;
  return data?.isApprover === true && (data.role === "admin" || data.role === "superuser");
}

export async function getSuperuserEmails(excludeEmail?: string): Promise<string[]> {
  if (!db) {
    return [];
  }

  const usersCol = getUsersCollectionName();
  const query = db.collection(usersCol).where("role", "==", "superuser");
  const snapshot = await firestoreQueryGet(
    query,
    "get site superusers for access request reminder",
    "pending access request reminder"
  );

  const exclude = excludeEmail ? excludeEmail.toLowerCase() : "";
  const emails: string[] = [];
  for (const doc of snapshot.docs) {
    const email = doc.id;
    if (!email || email.toLowerCase() === exclude) {
      continue;
    }
    const data = doc.data() as { inviteStatus?: string };
    if (data.inviteStatus === "pending") {
      continue;
    }
    emails.push(email);
  }
  return emails;
}

export async function resolveAccessRequestReminderRecipients(options: {
  reminderNumber: number;
  adminEmail: string;
}): Promise<{ toEmails: string[]; ccEmails: string[]; adminIsApprover: boolean }> {
  if (options.reminderNumber <= 1) {
    return { toEmails: [options.adminEmail], ccEmails: [], adminIsApprover: true };
  }

  const adminIsApprover = await isAssignedAdminStillApprover(options.adminEmail);
  const superusers = await getSuperuserEmails(options.adminEmail);
  if (adminIsApprover) {
    return { toEmails: [options.adminEmail], ccEmails: superusers, adminIsApprover: true };
  }
  return { toEmails: superusers, ccEmails: [], adminIsApprover: false };
}

export async function sendPendingAccessRequestNagEmail(options: {
  requesterEmail: string;
  requesterName: string;
  adminEmail: string;
  adminName: string;
  requestId: string;
  daysPending: number;
  reminderNumber: number;
  toEmails: string[];
  ccEmails?: string[];
  adminIsApprover?: boolean;
  referenceNote?: string;
  knowsAdmin?: boolean;
  nearestCenter?: string;
  connectionHistory?: string;
}): Promise<void> {
  if (!options.toEmails.length) {
    throw new Error("No reminder recipients");
  }

  const requesterName = unescapeName(options.requesterName);
  const adminName = unescapeName(options.adminName);
  const isFinal = options.reminderNumber >= 2;

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL;
  if (!baseUrl) {
    throw new Error("NEXT_PUBLIC_BASE_URL environment variable is required for email generation");
  }

  const siteConfig = await loadSiteConfig();
  const brand = siteConfig?.shortname || siteConfig?.name || process.env.SITE_ID || "Ananda Library Chatbot";
  const reviewUrl = `${baseUrl}/admin/approvals?request=${options.requestId}`;

  const prefix = isFinal ? "This is the final reminder" : "This is a reminder";
  let message = `${prefix}: ${requesterName} (${options.requesterEmail}) requested access to ${brand} ${options.daysPending} day${options.daysPending === 1 ? "" : "s"} ago, and the request is still pending.`;

  if (isFinal) {
    if (options.adminIsApprover === false) {
      message += `\n\nThe assigned admin is no longer an approver. Superusers for this site receive this email.`;
    } else {
      message += `\n\nSuperusers for this site are copied on this email.`;
    }
  }

  if (options.knowsAdmin === true) {
    message += `\n\nThe requester indicated that you know them.`;
  } else if (options.knowsAdmin === false) {
    message += `\n\n⚠️ Note: The requester indicated that they do not know you personally.`;
  }

  if (options.nearestCenter) {
    message += `\n\nNearest center: ${options.nearestCenter}`;
  }

  if (options.connectionHistory) {
    message += `\n\nAbout their connection:\n${options.connectionHistory}`;
  }

  if (options.referenceNote) {
    message += `\n\nSomeone who knows them:\n${options.referenceNote}`;
  }

  message += `\n\nPlease review this request and approve or deny access.`;

  const greeting =
    options.adminIsApprover === false ? "Hi," : `Hi ${adminName},`;

  const params = createEmailParams(
    process.env.CONTACT_EMAIL || "noreply@ananda.org", // pragma: allowlist secret
    options.toEmails,
    `Reminder: Pending ${brand} Access Request for ${requesterName}`,
    {
      greeting,
      message,
      baseUrl,
      siteId: process.env.SITE_ID,
      actionUrl: reviewUrl,
      actionText: "Review Request",
    },
    options.ccEmails
  );

  await sendOutboundEmail(params);
}
