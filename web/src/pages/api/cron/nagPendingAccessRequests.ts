/**
 * Cron: remind admins about pending access requests.
 * Reminder 1 after firstDelayHours (default 24h). Reminder 2 after secondDelayHours
 * (default 72h) with superuser CC. Then stop (maxCount, default 2).
 */

import type { NextApiRequest, NextApiResponse } from "next";
import firebase from "firebase-admin";
import { db } from "@/services/firebase";
import { withJwtOrCronAuth } from "@/utils/server/cronAuthUtils";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import { isDevelopment } from "@/utils/env";
import { firestoreQueryGet, firestoreSet } from "@/utils/server/firestoreRetryUtils";
import { daysSince } from "@/utils/server/dateUtils";
import { getSafeErrorMessage } from "@/utils/server/errorSanitization";
import { analyzeFirestoreError, notifyOpsOfIndexError } from "@/utils/server/firestoreIndexErrorHandler";
import {
  claimAccessRequestReminder,
  getDueReminderNumber,
  PENDING_NAG_SUCCESS_WRITE_ATTEMPTS,
  reminderReleaseFields,
  reminderSuccessFields,
  resolveAccessRequestReminderConfig,
  resolveAccessRequestReminderRecipients,
  sendPendingAccessRequestNagEmail,
} from "@/utils/server/pendingAccessRequestNagUtils";

interface PendingApprovalRequest {
  requestId: string;
  requesterEmail: string;
  requesterName: string;
  adminEmail: string;
  adminName: string;
  status: string;
  createdAt?: firebase.firestore.Timestamp;
  lastNaggedAt?: firebase.firestore.Timestamp;
  nagCount?: number;
  pendingNagReminder?: number;
  pendingNagClaimedAt?: firebase.firestore.Timestamp;
  referenceNote?: string;
  knowsAdmin?: boolean;
  nearestCenter?: string;
  connectionHistory?: string;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const allowed = await genericRateLimiter(req, res, {
    windowMs: 60 * 1000,
    max: 10,
    name: "nag-pending-access-requests",
  });
  if (!allowed) return;

  if (!db) {
    return res.status(503).json({ error: "Database not available" });
  }

  try {
    const siteConfig = await loadSiteConfig();
    const siteId = siteConfig?.siteId || process.env.SITE_ID || "default";
    const reminderConfig = resolveAccessRequestReminderConfig(siteConfig);

    // Access requests only exist on login-required sites
    if (!siteConfig?.requireLogin) {
      console.log(`📊 Skipping pending access request nags for site ${siteId} (requireLogin is false)`);
      return res.status(200).json({
        message: `Site ${siteId} does not require login - skipping pending access request nags`,
        processed: 0,
        sent: 0,
        skipped: 0,
        errors: 0,
      });
    }

    const envPrefix = isDevelopment() ? "dev" : "prod";
    const collectionName = `${envPrefix}_admin_approval_requests`;
    const cutoffMs = Date.now() - reminderConfig.firstDelayHours * 60 * 60 * 1000;
    const cutoffTimestamp = firebase.firestore.Timestamp.fromMillis(cutoffMs);

    const pendingQuery = db
      .collection(collectionName)
      .where("status", "==", "pending")
      .where("createdAt", "<=", cutoffTimestamp);

    const snapshot = await firestoreQueryGet(
      pendingQuery,
      "get pending access requests for nag emails",
      "pending access request nag cron"
    );

    let processed = 0;
    let sent = 0;
    let skipped = 0;
    let errors = 0;
    const errorsList: string[] = [];
    const sentList: { requestId: string; adminEmail: string; daysPending: number; reminderNumber: number }[] = [];

    for (const doc of snapshot.docs) {
      processed++;
      const data = doc.data() as PendingApprovalRequest;
      const requestId = data.requestId || doc.id;

      try {
        const reminderNumber = getDueReminderNumber({
          createdAt: data.createdAt,
          nagCount: data.nagCount,
          pendingNagReminder: data.pendingNagReminder,
          pendingNagClaimedAt: data.pendingNagClaimedAt,
          config: reminderConfig,
        });
        if (reminderNumber === null) {
          skipped++;
          continue;
        }

        if (!data.adminEmail || !data.requesterEmail) {
          skipped++;
          errorsList.push(`${requestId}: missing admin or requester email`);
          continue;
        }

        const recipients = await resolveAccessRequestReminderRecipients({
          reminderNumber,
          adminEmail: data.adminEmail,
        });
        if (recipients.toEmails.length === 0) {
          skipped++;
          errorsList.push(`${requestId}: no reminder recipients`);
          continue;
        }

        const claim = await claimAccessRequestReminder(doc.ref, reminderNumber, reminderConfig);
        if (!claim.claimed) {
          skipped++;
          continue;
        }

        const daysPending = daysSince(data.createdAt);

        try {
          await sendPendingAccessRequestNagEmail({
            requesterEmail: data.requesterEmail,
            requesterName: data.requesterName || data.requesterEmail,
            adminEmail: data.adminEmail,
            adminName: data.adminName || data.adminEmail,
            requestId,
            daysPending,
            reminderNumber,
            toEmails: recipients.toEmails,
            ccEmails: recipients.ccEmails,
            adminIsApprover: recipients.adminIsApprover,
            referenceNote: data.referenceNote,
            knowsAdmin: data.knowsAdmin,
            nearestCenter: data.nearestCenter,
            connectionHistory: data.connectionHistory,
          });
        } catch (sendError) {
          await firestoreSet(
            doc.ref,
            reminderReleaseFields(),
            { merge: true },
            "release pending access request reminder claim after send failure"
          );
          throw sendError;
        }

        for (let attempt = 1; attempt <= PENDING_NAG_SUCCESS_WRITE_ATTEMPTS; attempt++) {
          try {
            await firestoreSet(
              doc.ref,
              reminderSuccessFields(reminderNumber),
              { merge: true },
              "record pending access request reminder after send"
            );
            break;
          } catch (writeError) {
            if (attempt >= PENDING_NAG_SUCCESS_WRITE_ATTEMPTS) {
              throw writeError;
            }
            console.warn(
              `Retry ${attempt}/${PENDING_NAG_SUCCESS_WRITE_ATTEMPTS} recording reminder ${reminderNumber} for ${requestId}`
            );
          }
        }

        sent++;
        sentList.push({ requestId, adminEmail: data.adminEmail, daysPending, reminderNumber });
        console.log(
          `✅ Reminder ${reminderNumber} for pending request ${requestId} to ${recipients.toEmails.join(", ")} (${daysPending} days)`
        );
      } catch (error: any) {
        errors++;
        const message = error?.message || "Unknown error";
        errorsList.push(`${requestId}: ${message}`);
        console.error(`Error nagging pending access request ${requestId}:`, error);
      }
    }

    console.log(
      `📊 Pending access request nags: processed=${processed}, sent=${sent}, skipped=${skipped}, errors=${errors}`
    );

    return res.status(200).json({
      message: "Pending access request nags processed",
      processed,
      sent,
      skipped,
      errors,
      sentList,
      errorsList: errorsList.slice(0, 20),
    });
  } catch (error: any) {
    console.error("Error processing pending access request nags:", error);

    const envPrefix = isDevelopment() ? "dev" : "prod";
    const collectionName = `${envPrefix}_admin_approval_requests`;
    const indexAnalysis = analyzeFirestoreError(error);
    if (indexAnalysis.isIndexError) {
      await notifyOpsOfIndexError(error, {
        endpoint: "/api/cron/nagPendingAccessRequests",
        collection: collectionName,
        fields: ["status", "createdAt"],
        query: "pending access requests eligible for nag emails",
      });

      return res.status(503).json({
        error: indexAnalysis.userMessage,
        type: "firestore_index_error",
        adminMessage: indexAnalysis.adminMessage,
        indexUrl: indexAnalysis.indexUrl,
      });
    }

    const safeMessage = getSafeErrorMessage(error, "Failed to process pending access request nags");
    return res.status(500).json({ error: safeMessage });
  }
}

export default withJwtOrCronAuth(handler);
