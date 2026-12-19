import { NextApiRequest, NextApiResponse } from "next";
import firebase from "firebase-admin";
import { getFromCache, setInCache } from "@/utils/server/redisUtils";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { withApiMiddleware } from "@/utils/server/apiMiddleware";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import { db } from "@/services/firebase";
import { getUsersCollectionName } from "@/utils/server/firestoreUtils";
import { firestoreQueryGet } from "@/utils/server/firestoreRetryUtils";
import { notifyAdminApproversOpsFailure } from "@/utils/server/adminApproversOpsAlert";

interface AdminApprover {
  name: string;
  email: string;
  location: string;
}

interface Region {
  name: string;
  admins: AdminApprover[];
}

interface AdminApproversData {
  lastUpdated: string;
  regions: Region[];
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Apply rate limiting
  const allowed = await genericRateLimiter(req, res, {
    windowMs: 60 * 1000, // 1 minute
    max: 30, // 30 requests per minute
    name: "admin_approvers",
  });
  if (!allowed) return;

  let siteId = "unknown";
  try {
    // Load site configuration
    const siteConfig = await loadSiteConfig();
    if (!siteConfig?.siteId) {
      await notifyAdminApproversOpsFailure({
        siteId: "unknown",
        reason: "Site configuration is missing.",
        throttleSuffix: "missing-site-config",
      });
      return res.status(500).json({ error: "Site configuration not available" });
    }
    if (!siteConfig.requireLogin) {
      return res.status(403).json({ error: "Admin approver list is not available for this site" });
    }

    siteId = siteConfig.siteId;
    const cacheKey = `admin_approvers_${siteId}`;

    // Try to get from cache first (5-minute TTL)
    const cachedData = await getFromCache<AdminApproversData>(cacheKey);
    if (cachedData) {
      return res.status(200).json(cachedData);
    }

    if (!db) {
      await notifyAdminApproversOpsFailure({
        siteId,
        reason: "Database is not available.",
        throttleSuffix: "database-unavailable",
      });
      return res.status(503).json({ error: "Database not available" });
    }

    // Query Firestore for approvers
    const usersCol = getUsersCollectionName();
    const approversQuery = db
      .collection(usersCol)
      .where("isApprover", "==", true)
      .where("role", "in", ["admin", "superuser"]);

    const approversSnapshot = await firestoreQueryGet(
      approversQuery,
      "fetch admin approvers",
      `site: ${siteId}`
    );

    // Group approvers by location (region)
    const regionMap = new Map<string, AdminApprover[]>();

    approversSnapshot.docs.forEach((doc: firebase.firestore.QueryDocumentSnapshot) => {
      const data = doc.data();
      const email = doc.id; // Email is the document ID
      // Construct name from firstName/lastName, fallback to email
      const firstName = data.firstName || "";
      const lastName = data.lastName || "";
      const approverName = firstName && lastName ? `${firstName} ${lastName}` : firstName || lastName || email;
      const approverLocation = data.approverLocation || "";
      const approverRegion = data.approverRegion || "Global";

      const approver: AdminApprover = {
        name: approverName,
        email: email.toLowerCase(),
        location: approverLocation,
      };

      // Group by region name
      const regionName = approverRegion;
      if (!regionMap.has(regionName)) {
        regionMap.set(regionName, []);
      }
      regionMap.get(regionName)!.push(approver);
    });

    // Sort admins within each region by location:
    // For comma-separated locations like "Nevada City, CA", sort by last part (state/country)
    // first, then by preceding parts (city). Handles both "City, State" and "City, Country".
    const locationSortKey = (loc: string): [string, string] => {
      const lastComma = loc.lastIndexOf(",");
      if (lastComma === -1) return [loc.trim().toLowerCase(), ""];
      return [loc.slice(lastComma + 1).trim().toLowerCase(), loc.slice(0, lastComma).trim().toLowerCase()];
    };

    for (const admins of regionMap.values()) {
      admins.sort((a, b) => {
        const [aPrimary, aSecondary] = locationSortKey(a.location);
        const [bPrimary, bSecondary] = locationSortKey(b.location);
        return aPrimary.localeCompare(bPrimary) || aSecondary.localeCompare(bSecondary);
      });
    }

    // Convert map to regions array
    const regions: Region[] = Array.from(regionMap.entries()).map(([name, admins]) => ({
      name,
      admins,
    }));

    // Sort regions: alphabetically, but "Global" always last
    regions.sort((a, b) => {
      const aName = a.name.toLowerCase();
      const bName = b.name.toLowerCase();
      const aIsGlobal = aName === "global";
      const bIsGlobal = bName === "global";

      if (aIsGlobal && !bIsGlobal) return 1;
      if (!aIsGlobal && bIsGlobal) return -1;
      return aName.localeCompare(bName);
    });

    // If no approvers found, use fallback
    if (regions.length === 0) {
      const contactEmail = process.env.CONTACT_EMAIL;
      // Access requests are on when requireLogin is true. Zero Firestore
      // approvers blocks new-user admin selection. Alert for fallback and 404.
      await notifyAdminApproversOpsFailure({
        siteId,
        reason: contactEmail
          ? "Firestore returned zero approvers. CONTACT_EMAIL fallback is in use."
          : "Firestore returned zero approvers. CONTACT_EMAIL is not set.",
        throttleSuffix: "zero-firestore-approvers",
      });
      if (!contactEmail) {
        return res.status(404).json({
          error: "No approvers configured for this site and CONTACT_EMAIL not configured",
        });
      }

      const fallbackData: AdminApproversData = {
        lastUpdated: new Date().toISOString(),
        regions: [
          {
            name: "Global",
            admins: [
              {
                name: "Support",
                email: contactEmail.toLowerCase(),
                location: "Global Support Team",
              },
            ],
          },
        ],
      };

      // Cache fallback for shorter duration (1 minute)
      await setInCache(cacheKey, fallbackData, 60);
      return res.status(200).json(fallbackData);
    }

    const approversData: AdminApproversData = {
      lastUpdated: new Date().toISOString(),
      regions,
    };

    // Cache the result for 5 minutes (300 seconds)
    await setInCache(cacheKey, approversData, 300);

    return res.status(200).json(approversData);
  } catch (error: any) {
    console.error("Error fetching admin approvers:", error);
    await notifyAdminApproversOpsFailure({
      siteId,
      reason: "Handler or Firestore query failed.",
      throttleSuffix: "handler-error",
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withApiMiddleware(handler, { skipAuth: true });
