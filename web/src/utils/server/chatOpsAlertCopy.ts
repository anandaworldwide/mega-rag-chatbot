/** Ops-alert copy for chat quota, token, and backend 5xx failures. */

import {
  formatLlmApiKeyIdentityLine,
  getLlmApiKeyIdentity,
  type LlmApiKeyIdentity,
} from "@/utils/server/llmApiKeyIdentity";

export type ChatOpsAlertCopy = {
  subject: string;
  body: string;
};

export type ChatOpsSiteContext = {
  siteId: string;
  host: string;
  timeUtc: string;
};

function hostFromEnvUrl(raw: string | undefined): string {
  if (!raw) {
    return "unknown";
  }
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return url.host || "unknown";
  } catch {
    return raw.replace(/^https?:\/\//, "").split("/")[0] || "unknown";
  }
}

export function getOpsAlertSiteContext(nowIso?: string): ChatOpsSiteContext {
  return {
    siteId: process.env.SITE_ID || "unknown",
    host: hostFromEnvUrl(
      process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.NEXT_PUBLIC_BASE_URL || process.env.VERCEL_URL
    ),
    timeUtc: nowIso || new Date().toISOString(),
  };
}

export function buildChatOpsAlert(args: {
  failureType: string;
  nextStep: string;
  siteId: string;
  host: string;
  timeUtc: string;
}): ChatOpsAlertCopy {
  return {
    subject: args.failureType,
    body: [
      `Failure type: ${args.failureType}`,
      `Site: ${args.siteId} (${args.host})`,
      `Time (UTC): ${args.timeUtc}`,
      `Next step: ${args.nextStep}`,
    ].join("\n"),
  };
}

export function quotaOpsAlert(
  provider: string,
  site = getOpsAlertSiteContext(),
  extras?: {
    identity?: LlmApiKeyIdentity;
    teamPhrase?: string;
  }
): ChatOpsAlertCopy {
  const alert = buildChatOpsAlert({
    failureType: `provider credit or quota exhausted (${provider})`,
    nextStep: `Add credits or raise the spending limit for ${provider}.`,
    ...site,
  });
  const identity = extras?.identity ?? getLlmApiKeyIdentity(provider);
  const extraLines = [formatLlmApiKeyIdentityLine(identity)];
  if (extras?.teamPhrase) {
    extraLines.push(extras.teamPhrase);
  }
  return {
    subject: alert.subject,
    body: `${alert.body}\n${extraLines.join("\n")}`,
  };
}

export function backend5xxOpsAlert(
  httpStatus: number | string,
  route: string,
  site = getOpsAlertSiteContext()
): ChatOpsAlertCopy {
  return buildChatOpsAlert({
    failureType: `backend 5xx (HTTP ${httpStatus}, ${route})`,
    nextStep: `Check the Vercel logs for ${route} at this time.`,
    ...site,
  });
}
