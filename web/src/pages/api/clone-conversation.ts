/**
 * API endpoint to clone a conversation from a shared link
 *
 * This endpoint:
 * 1. Gets UUID from JWT token (login-required sites) or cookies (non-login sites)
 * 2. Loads the source conversation by docId
 * 3. Creates new conversation entries for the user
 * 4. Returns the new convId for redirection
 */

import { NextApiRequest, NextApiResponse } from "next";
import { getAnswersCollectionName } from "@/utils/server/firestoreUtils";
import { db } from "@/services/firebase";
import { getTokenFromRequest, verifyToken } from "@/utils/server/jwtUtils";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import {
  createSignedUUIDCookie,
  ensureAnonymousVisitorUuidCookie,
  getSecureUUID,
  resolveAuthenticatedProfileUuid,
  VISITOR_TOKEN_HEADER,
} from "@/utils/server/uuidUtils";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import { createIndexErrorResponse } from "@/utils/server/firestoreIndexErrorHandler";
import { randomUUID } from "crypto";
import { chatSnapshotExists, waitForChatDocument } from "@/utils/server/chatDocumentReady";

const FIRESTORE_BATCH_LIMIT = 500;

const CLONE_COPY_FIELDS = [
  "question",
  "answer",
  "sources",
  "title",
  "collection",
  "suggestions",
  "model",
  "mediaTypes",
  "selectedLibraries",
  "sourceCount",
  "titleScope",
  "restatedQuestion",
  "relatedQuestionsV2",
  "temperature",
  "isLocationQuery",
] as const;

function copyCloneFields(data: Record<string, unknown>): Record<string, unknown> {
  const copied: Record<string, unknown> = {};
  for (const field of CLONE_COPY_FIELDS) {
    if (data[field] !== undefined) {
      copied[field] = data[field];
    }
  }
  return copied;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Rate limiting
  const allowed = await genericRateLimiter(req, res, {
    windowMs: 60 * 1000,
    max: 10,
    name: "clone-conversation",
    message: "Too many clone requests. Please wait a moment and try again.",
  });
  if (!allowed) return;

  try {
    const { docId } = req.body;

    if (!docId || typeof docId !== "string") {
      return res.status(400).json({ error: "Invalid document ID" });
    }

    if (!db) {
      return res.status(500).json({ error: "Database connection not available" });
    }

    const siteConfig = loadSiteConfigSync();

    // Get UUID and email based on site configuration
    let userUuid: string;
    let userEmail: string | null = null;

    if (siteConfig?.requireLogin) {
      // Bearer from fetchWithAuth, or the signed-in authToken cookie.
      // Share pages skip _app token bootstrap, so one of these may be missing.
      try {
        let tokenPayload;
        try {
          tokenPayload = getTokenFromRequest(req);
        } catch {
          const authCookie = req.cookies?.authToken;
          if (!authCookie) {
            return res.status(401).json({ error: "Authentication required. Please log in to continue." });
          }
          tokenPayload = verifyToken(authCookie);
        }
        if (tokenPayload.uuid) {
          userUuid = tokenPayload.uuid;
          userEmail = tokenPayload.email || null;
        } else {
          const resolved = await resolveAuthenticatedProfileUuid(tokenPayload);
          if (!resolved.success) {
            return res.status(resolved.statusCode).json({ error: resolved.error });
          }
          userUuid = resolved.uuid;
          userEmail = tokenPayload.email || null;
        }
      } catch (_error) {
        return res.status(401).json({ error: "Authentication required. Please log in to continue." });
      }
    } else {
      // No-login sites: reuse a signed uuid cookie, or issue one on this request.
      // Share pages skip /api/web-token on load, so the cookie may be missing.
      const uuidResult = getSecureUUID(req, res);
      if (uuidResult.success) {
        userUuid = uuidResult.uuid;
      } else if (uuidResult.error === "UUID not found in cookies") {
        const createdUuid = ensureAnonymousVisitorUuidCookie(req, res);
        if (!createdUuid) {
          return res.status(uuidResult.statusCode).json({ error: uuidResult.error });
        }
        userUuid = createdUuid;
      } else {
        return res.status(uuidResult.statusCode).json({ error: uuidResult.error });
      }
      res.setHeader(VISITOR_TOKEN_HEADER, createSignedUUIDCookie(userUuid));
    }

    // TypeScript guard: db is not null at this point
    const database = db;

    const collectionName = getAnswersCollectionName();

    // Fetch the source document to get convId
    const sourceDocRef = database.collection(collectionName).doc(docId);
    const sourceDocSnapshot = await waitForChatDocument(() => sourceDocRef.get(), chatSnapshotExists);

    if (!sourceDocSnapshot.exists) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    const sourceData = sourceDocSnapshot.data();
    if (!sourceData || !sourceData.convId) {
      return res.status(404).json({ error: "Invalid conversation data" });
    }

    // Fetch messages in the source conversation up to and including the shared docId
    const sourceConvId = sourceData.convId;
    const sourceTimestamp = sourceData.timestamp;

    // Build query to get messages up to the shared timestamp
    const conversationQuery = database
      .collection(collectionName)
      .where("convId", "==", sourceConvId)
      .where("timestamp", "<=", sourceTimestamp)
      .orderBy("timestamp", "asc");

    const conversationSnapshot = await conversationQuery.get();

    if (conversationSnapshot.empty) {
      return res.status(404).json({ error: "Conversation messages not found" });
    }

    // Generate new IDs for the cloned conversation
    const newConvId = randomUUID();

    // Copy display fields only. Leave source ip, email, history, and uuid behind.
    const clonedMessages: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, unknown> }> = [];
    const baseTimestamp = new Date();

    conversationSnapshot.docs.forEach((doc, index) => {
      const data = (doc.data() || {}) as Record<string, unknown>;
      const newDocRef = database.collection(collectionName).doc();
      const messageTimestamp = new Date(baseTimestamp.getTime() + index * 1000);

      const clonedData: Record<string, unknown> = {
        ...copyCloneFields(data),
        convId: newConvId,
        uuid: userUuid,
        timestamp: messageTimestamp,
        clonedFrom: doc.id,
        clonedAt: baseTimestamp,
      };

      if (userEmail) {
        clonedData.email = userEmail;
      }

      clonedMessages.push({ ref: newDocRef, data: clonedData });
    });

    for (let offset = 0; offset < clonedMessages.length; offset += FIRESTORE_BATCH_LIMIT) {
      const batch = database.batch();
      for (const message of clonedMessages.slice(offset, offset + FIRESTORE_BATCH_LIMIT)) {
        batch.set(message.ref, message.data);
      }
      await batch.commit();
    }

    return res.status(200).json({
      success: true,
      convId: newConvId,
      messageCount: clonedMessages.length,
    });
  } catch (error: any) {
    console.error("Error cloning conversation:", error);

    // Check if this is a Firestore index error and send ops alert if needed
    const indexErrorResponse = createIndexErrorResponse(error, {
      endpoint: "/api/clone-conversation",
      collection: getAnswersCollectionName(),
      fields: ["convId", "timestamp"],
      query: `where("convId", "==", ...).orderBy("timestamp", "asc")`,
    });

    if (indexErrorResponse.type === "firestore_index_error") {
      return res.status(503).json(indexErrorResponse);
    }

    return res.status(500).json({ error: "Failed to clone conversation" });
  }
}
