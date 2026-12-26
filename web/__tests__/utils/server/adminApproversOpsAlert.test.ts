/**
 * @jest-environment node
 */

import {
  isAdminApproversApiPath,
  notifyAdminApproversOpsFailure,
  notifyAdminApproversAuthRejection,
} from "@/utils/server/adminApproversOpsAlert";
import { sendOpsAlert } from "@/utils/server/emailOps";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";

jest.mock("@/utils/server/emailOps", () => ({
  sendOpsAlert: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn(),
}));

const mockSendOpsAlert = sendOpsAlert as jest.MockedFunction<typeof sendOpsAlert>;
const mockLoadSiteConfigSync = loadSiteConfigSync as jest.MockedFunction<typeof loadSiteConfigSync>;

describe("adminApproversOpsAlert", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendOpsAlert.mockResolvedValue(true);
  });

  describe("isAdminApproversApiPath", () => {
    it("matches /api/admin/approvers and ignores query strings", () => {
      expect(isAdminApproversApiPath("/api/admin/approvers")).toBe(true);
      expect(isAdminApproversApiPath("/api/admin/approvers?x=1")).toBe(true);
      expect(isAdminApproversApiPath("/api/admin/requestApproval")).toBe(false);
      expect(isAdminApproversApiPath("/api/admin/approvers/extra")).toBe(false);
      expect(isAdminApproversApiPath(undefined)).toBe(false);
      expect(isAdminApproversApiPath(null)).toBe(false);
    });
  });

  describe("notifyAdminApproversOpsFailure", () => {
    it("sends a throttled ops alert with siteId and reason", async () => {
      await notifyAdminApproversOpsFailure({
        siteId: "login-site",
        reason: "Database is not available.",
        throttleSuffix: "database-unavailable",
      });

      expect(mockSendOpsAlert).toHaveBeenCalledWith(
        "Admin approver list failure",
        "Admin approver list failed for site login-site. Reason: Database is not available.",
        expect.objectContaining({
          context: expect.objectContaining({
            siteId: "login-site",
            endpoint: "/api/admin/approvers",
            reason: "Database is not available.",
          }),
        }),
        expect.objectContaining({
          throttleKey: "admin-approvers:login-site:database-unavailable",
          throttleMs: 15 * 60 * 1000,
        })
      );
    });

    it("uses unknown when siteId is missing", async () => {
      await notifyAdminApproversOpsFailure({
        siteId: "  ",
        reason: "Site configuration is missing.",
        throttleSuffix: "missing-site-config",
      });

      expect(mockSendOpsAlert).toHaveBeenCalledWith(
        "Admin approver list failure",
        "Admin approver list failed for site unknown. Reason: Site configuration is missing.",
        expect.objectContaining({
          context: expect.objectContaining({ siteId: "unknown" }),
        }),
        expect.objectContaining({
          throttleKey: "admin-approvers:unknown:missing-site-config",
        })
      );
    });

    it("does not throw when sendOpsAlert rejects", async () => {
      mockSendOpsAlert.mockRejectedValueOnce(new Error("SES down"));
      await expect(
        notifyAdminApproversOpsFailure({
          siteId: "login-site",
          reason: "Handler or Firestore query failed.",
          throttleSuffix: "handler-error",
          error: new Error("Firestore error"),
        })
      ).resolves.toBeUndefined();
    });
  });

  describe("notifyAdminApproversAuthRejection", () => {
    it("sends a throttled alert on a login site", async () => {
      mockLoadSiteConfigSync.mockReturnValue({
        siteId: "login-site",
        requireLogin: true,
      } as ReturnType<typeof loadSiteConfigSync>);

      await notifyAdminApproversAuthRejection({
        pathname: "/api/admin/approvers",
        status: 401,
        reason: "Proxy rejected the request with status 401.",
      });

      expect(mockSendOpsAlert).toHaveBeenCalledWith(
        "Admin approver list failure",
        "Admin approver list failed for site login-site. Reason: Proxy rejected the request with status 401.",
        expect.objectContaining({
          context: expect.objectContaining({
            siteId: "login-site",
            reason: "Proxy rejected the request with status 401.",
          }),
        }),
        expect.objectContaining({
          throttleKey: "admin-approvers:login-site:auth-401",
          throttleMs: 15 * 60 * 1000,
        })
      );
    });

    it("does not alert on a non-login site", () => {
      mockLoadSiteConfigSync.mockReturnValue({
        siteId: "public-site",
        requireLogin: false,
      } as ReturnType<typeof loadSiteConfigSync>);

      notifyAdminApproversAuthRejection({
        pathname: "/api/admin/approvers",
        status: 403,
        reason: "Proxy rejected the request with status 403.",
      });

      expect(mockSendOpsAlert).not.toHaveBeenCalled();
    });

    it("does not alert for other paths", () => {
      mockLoadSiteConfigSync.mockReturnValue({
        siteId: "login-site",
        requireLogin: true,
      } as ReturnType<typeof loadSiteConfigSync>);

      notifyAdminApproversAuthRejection({
        pathname: "/api/chats",
        status: 401,
        reason: "Proxy rejected the request with status 401.",
      });

      expect(mockSendOpsAlert).not.toHaveBeenCalled();
    });

    it("does not throw when sendOpsAlert rejects", async () => {
      mockLoadSiteConfigSync.mockReturnValue({
        siteId: "login-site",
        requireLogin: true,
      } as ReturnType<typeof loadSiteConfigSync>);
      mockSendOpsAlert.mockRejectedValueOnce(new Error("SES down"));

      await expect(
        notifyAdminApproversAuthRejection({
          pathname: "/api/admin/approvers",
          status: 401,
          reason: "Proxy rejected the request with status 401.",
        })
      ).resolves.toBeUndefined();
    });
  });
});
