/** @jest-environment node */

import { NextApiRequest, NextApiResponse } from "next";
import { createMocks } from "node-mocks-http";
import handler from "@/pages/api/siteFlags";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import type { SiteConfig } from "@/types/siteConfig";

jest.mock("@/utils/server/apiMiddleware", () => ({ withApiMiddleware: (h: unknown) => h }));
jest.mock("@/utils/server/loadSiteConfig");
jest.mock("@/utils/server/genericRateLimiter");

const mockLoadSiteConfig = loadSiteConfigSync as jest.MockedFunction<typeof loadSiteConfigSync>;
const mockRateLimiter = genericRateLimiter as jest.MockedFunction<typeof genericRateLimiter>;

function getRequest() {
  return createMocks<NextApiRequest, NextApiResponse>({ method: "GET" });
}

describe("/api/siteFlags", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRateLimiter.mockResolvedValue(true);
  });

  test("returns true when enableFollowUpStreaming is true", async () => {
    mockLoadSiteConfig.mockReturnValue({ enableFollowUpStreaming: true } as SiteConfig);
    const { req, res } = getRequest();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toEqual({ enableFollowUpStreaming: true });
  });

  test("sets Cache-Control no-store on GET responses", async () => {
    mockLoadSiteConfig.mockReturnValue({ enableFollowUpStreaming: true } as SiteConfig);
    const { req, res } = getRequest();
    await handler(req, res);
    expect(res.getHeader("Cache-Control")).toBe("no-store");
  });

  test("returns false when enableFollowUpStreaming is false", async () => {
    mockLoadSiteConfig.mockReturnValue({ enableFollowUpStreaming: false } as SiteConfig);
    const { req, res } = getRequest();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toEqual({ enableFollowUpStreaming: false });
  });

  test("returns false when enableFollowUpStreaming is omitted", async () => {
    mockLoadSiteConfig.mockReturnValue({} as SiteConfig);
    const { req, res } = getRequest();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toEqual({ enableFollowUpStreaming: false });
  });

  test("returns 500 when site config fails to load", async () => {
    mockLoadSiteConfig.mockReturnValue(null);
    const { req, res } = getRequest();
    await handler(req, res);
    expect(res.statusCode).toBe(500);
  });

  test("returns 405 for non-GET requests", async () => {
    mockLoadSiteConfig.mockReturnValue({} as SiteConfig);
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "POST" });
    await handler(req, res);
    expect(res.statusCode).toBe(405);
  });
});
