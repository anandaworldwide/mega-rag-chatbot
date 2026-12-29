/**
 * Public site flags for embed clients.
 * Returns only boolean flags from site config. It does not return secrets.
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { withApiMiddleware } from "@/utils/server/apiMiddleware";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";

async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  // Do not store this response. Flag changes take effect at once.
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const isAllowed = await genericRateLimiter(req, res, {
    windowMs: 5 * 60 * 1000,
    max: 100,
    name: "site-flags",
  });
  if (!isAllowed) {
    return;
  }

  const siteConfig = loadSiteConfigSync();
  if (!siteConfig) {
    res.status(500).json({ error: "Failed to load site configuration" });
    return;
  }

  res.status(200).json({
    enableFollowUpStreaming: siteConfig.enableFollowUpStreaming === true,
  });
}

export default withApiMiddleware(handler, { skipAuth: true });
