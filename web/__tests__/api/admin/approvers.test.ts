import { createMocks } from "node-mocks-http";
import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/admin/approvers";
import { sendOpsAlert } from "@/utils/server/emailOps";

// Mock dependencies
jest.mock("@/utils/server/emailOps", () => ({
  sendOpsAlert: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/redisUtils", () => ({
  getFromCache: jest.fn(),
  setInCache: jest.fn(),
}));

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn(),
}));

jest.mock("@/utils/server/apiMiddleware", () => ({
  withApiMiddleware: jest.fn((handler) => handler),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfig: jest.fn(),
}));

jest.mock("@/utils/server/firestoreUtils", () => ({
  getUsersCollectionName: jest.fn(() => "test_users"),
}));

jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreQueryGet: jest.fn(),
}));

jest.mock("@/services/firebase", () => ({
  db: {
    collection: jest.fn(),
  },
}));

describe("/api/admin/approvers", () => {
  const redisUtils = jest.requireMock("@/utils/server/redisUtils");
  const { genericRateLimiter } = jest.requireMock("@/utils/server/genericRateLimiter");
  const loadSiteConfig = jest.requireMock("@/utils/server/loadSiteConfig");
  const { firestoreQueryGet } = jest.requireMock("@/utils/server/firestoreRetryUtils");
  const { db } = jest.requireMock("@/services/firebase");
  const mockSendOpsAlert = sendOpsAlert as jest.MockedFunction<typeof sendOpsAlert>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSendOpsAlert.mockResolvedValue(true);
  });

  function expectOpsAlert(siteId: string, reasonPart: string, throttleSuffix: string) {
    expect(mockSendOpsAlert).toHaveBeenCalledWith(
      "Admin approver list failure",
      expect.stringContaining(`site ${siteId}`),
      expect.objectContaining({
        context: expect.objectContaining({
          siteId,
          endpoint: "/api/admin/approvers",
          reason: expect.stringContaining(reasonPart),
        }),
      }),
      expect.objectContaining({
        throttleKey: `admin-approvers:${siteId}:${throttleSuffix}`,
        throttleMs: 15 * 60 * 1000,
      })
    );
  }

  it("should return 405 for non-GET requests", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "POST",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(405);
  });

  it("should apply rate limiting", async () => {
    genericRateLimiter.mockResolvedValue(false);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(genericRateLimiter).toHaveBeenCalled();
    // Rate limiter returns early, no further processing
  });

  it("should return cached data when available", async () => {
    const mockData = {
      lastUpdated: "2025-10-03T00:00:00.000Z",
      regions: [{ name: "Americas", admins: [] }],
    };

    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(mockData);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toEqual(mockData);
    expect(firestoreQueryGet).not.toHaveBeenCalled();
    expect(mockSendOpsAlert).not.toHaveBeenCalled();
  });

  it("should fetch from Firestore when cache is empty", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const mockDoc1 = {
      id: "admin1@example.com",
      data: () => ({
        firstName: "John",
        lastName: "Doe",
        approverLocation: "Nevada City, CA",
        approverRegion: "United States",
      }),
    };

    const mockDoc2 = {
      id: "admin2@example.com",
      data: () => ({
        firstName: "Jane",
        lastName: "Smith",
        approverLocation: "London",
        approverRegion: "Europe",
      }),
    };

    firestoreQueryGet.mockResolvedValue({
      docs: [mockDoc1, mockDoc2],
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();
    expect(data).toHaveProperty("lastUpdated");
    expect(data).toHaveProperty("regions");
    expect(data.regions).toHaveLength(2);
    expect(redisUtils.setInCache).toHaveBeenCalledWith(
      "admin_approvers_ananda",
      expect.objectContaining({ regions: expect.any(Array) }),
      300
    );
  });

  it("returns 403 when requireLogin is false", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "crystal", requireLogin: false });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res._getJSONData()).toEqual({ error: "Admin approver list is not available for this site" });
    expect(redisUtils.getFromCache).not.toHaveBeenCalled();
    expect(mockSendOpsAlert).not.toHaveBeenCalled();
  });

  it("should return 500 when site config is unavailable", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue(null);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res._getJSONData()).toEqual({ error: "Site configuration not available" });
    expectOpsAlert("unknown", "Site configuration is missing.", "missing-site-config");
  });

  it("should return fallback admin approver when no approvers found and CONTACT_EMAIL is set", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);
    firestoreQueryGet.mockResolvedValue({ docs: [] });

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    // Mock CONTACT_EMAIL environment variable
    const originalContactEmail = process.env.CONTACT_EMAIL;
    process.env.CONTACT_EMAIL = "support@ananda.org";

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();
    expect(data).toHaveProperty("lastUpdated");
    expect(data).toHaveProperty("regions");
    expect(data.regions).toHaveLength(1);
    expect(data.regions[0].name).toBe("Global");
    expect(data.regions[0].admins).toHaveLength(1);
    expect(data.regions[0].admins[0]).toEqual({
      name: "Support",
      email: "support@ananda.org",
      location: "Global Support Team",
    });
    expect(redisUtils.setInCache).toHaveBeenCalledWith(
      "admin_approvers_ananda",
      expect.objectContaining({ regions: expect.any(Array) }),
      60
    );
    expectOpsAlert("ananda", "CONTACT_EMAIL fallback is in use.", "zero-firestore-approvers");

    // Restore original env var
    process.env.CONTACT_EMAIL = originalContactEmail;
  });

  it("should return 404 when no approvers found and CONTACT_EMAIL is not set", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);
    firestoreQueryGet.mockResolvedValue({ docs: [] });

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    // Mock CONTACT_EMAIL not set
    const originalContactEmail = process.env.CONTACT_EMAIL;
    delete process.env.CONTACT_EMAIL;

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(res._getJSONData()).toEqual({
      error: "No approvers configured for this site and CONTACT_EMAIL not configured",
    });
    expectOpsAlert("ananda", "CONTACT_EMAIL is not set.", "zero-firestore-approvers");

    // Restore original env var
    process.env.CONTACT_EMAIL = originalContactEmail;
  });

  it("should group approvers by region and sort regions correctly", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const mockDocs = [
      {
        id: "admin1@example.com",
        data: () => ({
          firstName: "John",
          lastName: "Doe",
          approverLocation: "Nevada City, CA",
          approverRegion: "United States",
        }),
      },
      {
        id: "admin2@example.com",
        data: () => ({
          firstName: "Jane",
          lastName: "Smith",
          approverLocation: "London",
          approverRegion: "Europe",
        }),
      },
      {
        id: "admin3@example.com",
        data: () => ({
          firstName: "Bob",
          lastName: "Johnson",
          approverLocation: "Sydney",
          approverRegion: "Global",
        }),
      },
      {
        id: "admin4@example.com",
        data: () => ({
          firstName: "Alice",
          lastName: "Williams",
          approverLocation: "Toronto",
          approverRegion: "Canada",
        }),
      },
    ];

    firestoreQueryGet.mockResolvedValue({
      docs: mockDocs,
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();
    expect(data.regions).toHaveLength(4);

    // Check that regions are sorted alphabetically, but "Global" is last
    const regionNames = data.regions.map((r: any) => r.name);
    expect(regionNames[regionNames.length - 1]).toBe("Global");
    expect(regionNames.slice(0, -1).sort()).toEqual(["Canada", "Europe", "United States"]);
  });

  it("should sort admins within a region by location (state/country first, then city)", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const mockDocs = [
      // US admins - should sort by state abbreviation, then city
      { id: "sam@example.com", data: () => ({ firstName: "Sam", lastName: "Barone", approverLocation: "Monterey Bay Area, CA", approverRegion: "United States" }) },
      { id: "casey@example.com", data: () => ({ firstName: "Casey", lastName: "Hughes", approverLocation: "Encinitas, CA", approverRegion: "United States" }) },
      { id: "nancy@example.com", data: () => ({ firstName: "Nancy", lastName: "Phillips", approverLocation: "Washington, DC", approverRegion: "United States" }) },
      { id: "badri@example.com", data: () => ({ firstName: "Badri", lastName: "Matlock", approverLocation: "Portland, OR", approverRegion: "United States" }) },
      { id: "maitri@example.com", data: () => ({ firstName: "maitri", lastName: "Smithhisler", approverLocation: "Dallas, TX", approverRegion: "United States" }) },
      { id: "govinda@example.com", data: () => ({ firstName: "Govinda", lastName: "Frutos", approverLocation: "Holbrook, AZ", approverRegion: "United States" }) },
      { id: "nayaswami@example.com", data: () => ({ firstName: "Nayaswami", lastName: "Dharmadas", approverLocation: "Sacramento, CA", approverRegion: "United States" }) },
      // Asia-Pacific - mix of "City, Country" and single-part locations
      { id: "amit@example.com", data: () => ({ firstName: "Amit", lastName: "Purohit", approverLocation: "India", approverRegion: "Asia-Pacific" }) },
      { id: "kavita@example.com", data: () => ({ firstName: "Kavita", lastName: "Parshotam", approverLocation: "Hamilton, New Zealand", approverRegion: "Asia-Pacific" }) },
      { id: "jay@example.com", data: () => ({ firstName: "Jay", lastName: "Bhati", approverLocation: "New Zealand", approverRegion: "Asia-Pacific" }) },
    ];

    firestoreQueryGet.mockResolvedValue({ docs: mockDocs });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "GET" });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();

    // Find the United States region
    const usRegion = data.regions.find((r: any) => r.name === "United States");
    expect(usRegion).toBeDefined();
    const usLocations = usRegion.admins.map((a: any) => a.location);

    // Should sort by state (AZ, CA×3, DC, OR, TX) then by city within same state
    expect(usLocations).toEqual([
      "Holbrook, AZ",         // AZ
      "Encinitas, CA",        // CA - Encinitas
      "Monterey Bay Area, CA",// CA - Monterey
      "Sacramento, CA",       // CA - Sacramento
      "Washington, DC",       // DC
      "Portland, OR",         // OR
      "Dallas, TX",           // TX
    ]);

    // Asia-Pacific: single-part "India" sorts before "New Zealand" (both no comma),
    // and "Hamilton, New Zealand" sorts by "New Zealand" then "Hamilton"
    const apacRegion = data.regions.find((r: any) => r.name === "Asia-Pacific");
    expect(apacRegion).toBeDefined();
    const apacLocations = apacRegion.admins.map((a: any) => a.location);

    // "India" (no comma → primary="india"), "New Zealand" (primary="new zealand"),
    // "Hamilton, New Zealand" (primary="new zealand", secondary="hamilton")
    expect(apacLocations).toEqual([
      "India",
      "New Zealand",
      "Hamilton, New Zealand",
    ]);
  });

  it("should handle approvers with missing firstName/lastName", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const mockDocs = [
      {
        id: "admin1@example.com",
        data: () => ({
          firstName: "John",
          lastName: "",
          approverLocation: "Nevada City, CA",
          approverRegion: "United States",
        }),
      },
      {
        id: "admin2@example.com",
        data: () => ({
          firstName: "",
          lastName: "Smith",
          approverLocation: "London",
          approverRegion: "Europe",
        }),
      },
      {
        id: "admin3@example.com",
        data: () => ({
          firstName: "",
          lastName: "",
          approverLocation: "",
          approverRegion: "Global",
        }),
      },
    ];

    firestoreQueryGet.mockResolvedValue({
      docs: mockDocs,
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();
    expect(data.regions).toHaveLength(3);

    // Regions are sorted alphabetically, but "Global" is last
    const globalRegion = data.regions.find((r: any) => r.name === "Global");

    // Find approvers by email since order may vary
    const admin1 = data.regions.flatMap((r: any) => r.admins).find((a: any) => a.email === "admin1@example.com");
    const admin2 = data.regions.flatMap((r: any) => r.admins).find((a: any) => a.email === "admin2@example.com");
    const admin3 = data.regions.flatMap((r: any) => r.admins).find((a: any) => a.email === "admin3@example.com");

    expect(admin1.name).toBe("John");
    expect(admin2.name).toBe("Smith");
    expect(admin3.name).toBe("admin3@example.com");
    expect(globalRegion.name).toBe("Global");
    expect(globalRegion.admins).toHaveLength(1);
  });

  it("should return 503 when database is unavailable", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);

    // Mock db as null/falsy to trigger the database check
    const firebaseModule = jest.requireMock("@/services/firebase");
    const originalDb = firebaseModule.db;
    Object.defineProperty(firebaseModule, "db", {
      value: null,
      writable: true,
      configurable: true,
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(503);
    expect(res._getJSONData()).toEqual({ error: "Database not available" });
    expectOpsAlert("ananda", "Database is not available.", "database-unavailable");

    // Restore db
    Object.defineProperty(firebaseModule, "db", {
      value: originalDb,
      writable: true,
      configurable: true,
    });
  });

  it("should handle errors gracefully", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "ananda", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);
    firestoreQueryGet.mockRejectedValue(new Error("Firestore error"));

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res._getJSONData()).toEqual({ error: "Internal server error" });
    expectOpsAlert("ananda", "Handler or Firestore query failed.", "handler-error");
  });

  it("still returns 500 when sendOpsAlert rejects after a query error", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "[REDACTED]", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);
    firestoreQueryGet.mockRejectedValue(new Error("Firestore error"));
    mockSendOpsAlert.mockRejectedValueOnce(new Error("SES down"));

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res._getJSONData()).toEqual({ error: "Internal server error" });
  });

  it("still returns 404 when sendOpsAlert rejects after zero approvers", async () => {
    genericRateLimiter.mockResolvedValue(true);
    loadSiteConfig.loadSiteConfig.mockResolvedValue({ siteId: "[REDACTED]", requireLogin: true });
    redisUtils.getFromCache.mockResolvedValue(null);
    firestoreQueryGet.mockResolvedValue({ docs: [] });
    mockSendOpsAlert.mockRejectedValueOnce(new Error("SES down"));

    const mockCollection = jest.fn(() => ({
      where: jest.fn(() => ({
        where: jest.fn(() => ({
          where: jest.fn(),
        })),
      })),
    }));
    db.collection = mockCollection;

    const originalContactEmail = process.env.CONTACT_EMAIL;
    delete process.env.CONTACT_EMAIL;

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: "GET",
    });

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    process.env.CONTACT_EMAIL = originalContactEmail;
  });
});
