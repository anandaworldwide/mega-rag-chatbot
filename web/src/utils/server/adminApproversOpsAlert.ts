import { loadSiteConfigSync } from "./loadSiteConfig";

const ALERT_THROTTLE_MS = 15 * 60 * 1000;

/**
 * True when the request path is /api/admin/approvers.
 * Ignore query strings.
 */
export function isAdminApproversApiPath(pathname: string | undefined | null): boolean {
  if (!pathname) {
    return false;
  }
  const path = pathname.split("?")[0];
  return path === "/api/admin/approvers";
}

/**
 * Send a throttled ops alert for admin approver list failures.
 * Load emailOps only when this function runs. Alert errors must not throw.
 */
export async function notifyAdminApproversOpsFailure(args: {
  siteId: string | undefined | null;
  reason: string;
  throttleSuffix: string;
  error?: Error;
}): Promise<void> {
  const siteId = args.siteId && args.siteId.trim() ? args.siteId.trim() : "unknown";
  try {
    const { sendOpsAlert } = await import("./emailOps");
    await sendOpsAlert(
      "Admin approver list failure",
      `Admin approver list failed for site ${siteId}. Reason: ${args.reason}`,
      {
        error: args.error,
        context: {
          siteId,
          endpoint: "/api/admin/approvers",
          reason: args.reason,
        },
      },
      {
        throttleKey: `admin-approvers:${siteId}:${args.throttleSuffix}`,
        throttleMs: ALERT_THROTTLE_MS,
      }
    );
  } catch (alertError) {
    console.error("Failed to send admin approvers ops alert:", alertError);
  }
}

/**
 * Alert when Node auth rejects /api/admin/approvers on a login site.
 * Skip non-login sites. Those sites return 403 from the handler on purpose.
 * This function does not throw.
 */
export async function notifyAdminApproversAuthRejection(args: {
  pathname: string | undefined | null;
  status: 401 | 403;
  reason: string;
}): Promise<void> {
  if (!isAdminApproversApiPath(args.pathname)) {
    return;
  }
  const siteConfig = loadSiteConfigSync();
  if (!siteConfig?.requireLogin) {
    return;
  }
  await notifyAdminApproversOpsFailure({
    siteId: siteConfig.siteId || process.env.SITE_ID || "unknown",
    reason: args.reason,
    throttleSuffix: `auth-${args.status}`,
  });
}
