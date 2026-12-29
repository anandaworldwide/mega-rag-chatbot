/** @jest-environment node */

import bundledSiteConfigs from "../../../site-config/config.json";
import { applyLibraryAccessGate } from "@/utils/server/libraryAccess";
import { buildLibraryFilter } from "@/utils/server/authorScopeRetrieval";
import { warnAutoAuthorScopeConfigConflict } from "@/utils/server/loadSiteConfig";
import { calculateSources, planLibraryRetrieval } from "@/utils/server/ragDocumentUtils";
import type { SiteConfig } from "@/types/siteConfig";
import { hasWeightedLibraries, normalizeLibraryEntries } from "@/utils/libraryEntries";
import type { LibraryConfigEntry } from "@/types/siteConfig";
import { TEST_ACCESS_EMAIL_ENV } from "./testAccessEmailEnv";

const lucaLibraries = bundledSiteConfigs.ananda.includedLibraries as LibraryConfigEntry[];
const anandaPublicLibraries = bundledSiteConfigs["ananda-public"].includedLibraries as LibraryConfigEntry[];
const lucaSourceCount = bundledSiteConfigs.ananda.defaultNumSources ?? 4;
const anandaPublicSourceCount = bundledSiteConfigs["ananda-public"].defaultNumSources ?? 4;

const LUCA_LIBRARY_NAMES = [
  "Ananda Library",
  "Ananda Youtube",
  "Treasures",
  "The Bhaktan Files",
  "ananda.org",
  "Crystal Clarity",
  "Ananda Family Wiki",
];

describe("library retrieval planning", () => {
  const originalTestEmails = process.env.TEST_LIBRARY_EMAILS;

  afterEach(() => {
    if (originalTestEmails === undefined) {
      delete process.env.TEST_LIBRARY_EMAILS;
    } else {
      process.env.TEST_LIBRARY_EMAILS = originalTestEmails;
    }
  });

  test("hasWeightedLibraries is false for objects that only have accessEmailsEnv", () => {
    expect(hasWeightedLibraries(lucaLibraries)).toBe(false);
    expect(hasWeightedLibraries(anandaPublicLibraries)).toBe(true);
    expect(hasWeightedLibraries([{ name: "Wiki", accessEmailsEnv: "TEST_LIBRARY_EMAILS" }])).toBe(false);
    expect(hasWeightedLibraries([{ name: "Weighted", weight: 2 }])).toBe(true);
    expect(hasWeightedLibraries(["plain", { name: "also-plain" }])).toBe(false);
  });

  test("normalizeLibraryEntries never leaves name undefined for mixed string and object entries", () => {
    const normalized = normalizeLibraryEntries(lucaLibraries);
    expect(normalized.map((entry) => entry.name)).toEqual(LUCA_LIBRARY_NAMES);
    expect(normalized.every((entry) => typeof entry.name === "string" && entry.name.length > 0)).toBe(true);
    expect(normalized[normalized.length - 1]).toEqual({ name: "Ananda Family Wiki" });
    expect(normalized.some((entry) => "weight" in entry && entry.weight != null)).toBe(false);
  });

  test("Luca's real config.json uses one unweighted Pinecone query with all 7 libraries and the normal source count", () => {
    expect(lucaLibraries).toEqual([
      "Ananda Library",
      "Ananda Youtube",
      "Treasures",
      "The Bhaktan Files",
      "ananda.org",
      "Crystal Clarity",
      { name: "Ananda Family Wiki" },
    ]);
    expect(lucaSourceCount).toBe(8);

    const plan = planLibraryRetrieval(lucaLibraries, lucaSourceCount);
    expect(plan).toEqual({
      mode: "unweighted",
      libraryNames: LUCA_LIBRARY_NAMES,
      sourceCount: 8,
    });

    const filter = buildLibraryFilter(plan.mode === "unweighted" ? plan.libraryNames : [], undefined);
    const libraryClause = (filter.$and as Array<Record<string, unknown>>).find((clause) => "library" in clause);
    expect(libraryClause).toEqual({ library: { $in: LUCA_LIBRARY_NAMES } });
    expect(plan.mode === "unweighted" && plan.libraryNames.includes("Ananda Family Wiki")).toBe(true);

    // The old object-means-weighted path split 4 sources across 7 libraries and left wiki at 0.
    const buggyAllocation = calculateSources(lucaSourceCount, lucaLibraries);
    const wikiSources = buggyAllocation.find((entry) => entry.name === "Ananda Family Wiki")?.sources; // pragma: allowlist secret
    expect(wikiSources).toBe(1);
  });

  test("a config with real weights still uses weighted allocation exactly as before", () => {
    expect(anandaPublicLibraries).toEqual([
      { name: "ananda.org", weight: 67 },
      { name: "Crystal Clarity", weight: 33 },
    ]);
    expect(anandaPublicSourceCount).toBe(6);

    const plan = planLibraryRetrieval(anandaPublicLibraries, anandaPublicSourceCount);
    expect(plan.mode).toBe("weighted");
    if (plan.mode !== "weighted") {
      throw new Error("expected weighted plan");
    }
    expect(plan.allocations).toEqual([
      { name: "ananda.org", sources: 4 },
      { name: "Crystal Clarity", sources: 2 },
    ]);
    expect(plan.allocations).toEqual(calculateSources(anandaPublicSourceCount, anandaPublicLibraries));
    expect(plan.allocations.reduce((sum, entry) => sum + entry.sources, 0)).toBe(6);
  });

  test("a signed-in user who is not on any email list still includes the wiki in retrieval", () => {
    const siteConfig = { includedLibraries: lucaLibraries };

    const visitor = applyLibraryAccessGate(siteConfig, "visitor@ananda.org", undefined);
    const visitorPlan = planLibraryRetrieval(visitor.siteConfig.includedLibraries, lucaSourceCount);

    expect(visitorPlan.mode).toBe("unweighted");
    if (visitorPlan.mode !== "unweighted") {
      throw new Error("expected unweighted plan");
    }
    expect(visitorPlan.libraryNames).toEqual(LUCA_LIBRARY_NAMES);
    expect(visitorPlan.sourceCount).toBe(8);
  });

  test("a library that uses accessEmailsEnv stays limited to its listed emails during retrieval", () => {
    process.env.TEST_LIBRARY_EMAILS = "allowed@ananda.org";
    const restricted = { name: "Private Notes", accessEmailsEnv: "TEST_LIBRARY_EMAILS" };
    const siteConfig = { includedLibraries: [...lucaLibraries, restricted] };

    const listed = applyLibraryAccessGate(siteConfig, "allowed@ananda.org", undefined, TEST_ACCESS_EMAIL_ENV);
    const visitor = applyLibraryAccessGate(siteConfig, "visitor@ananda.org", undefined, TEST_ACCESS_EMAIL_ENV);

    const listedPlan = planLibraryRetrieval(listed.siteConfig.includedLibraries, lucaSourceCount);
    const visitorPlan = planLibraryRetrieval(visitor.siteConfig.includedLibraries, lucaSourceCount);

    expect(listedPlan.mode).toBe("unweighted");
    expect(visitorPlan.mode).toBe("unweighted");
    if (listedPlan.mode !== "unweighted" || visitorPlan.mode !== "unweighted") {
      throw new Error("expected unweighted plans");
    }

    expect(listedPlan.libraryNames).toEqual([...LUCA_LIBRARY_NAMES, "Private Notes"]);
    expect(visitorPlan.libraryNames).toEqual(LUCA_LIBRARY_NAMES);
    expect(listedPlan.sourceCount).toBe(8);
    expect(visitorPlan.sourceCount).toBe(8);
  });

  test("a wiki object without weight does not trip the auto-author-scope weighted-library warning", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      warnAutoAuthorScopeConfigConflict({
        siteId: "ananda",
        enableAutoAuthorScope: true,
        includedLibraries: lucaLibraries,
      } as SiteConfig);
      expect(warn).not.toHaveBeenCalled();

      warn.mockClear();
      warnAutoAuthorScopeConfigConflict({
        siteId: "ananda-public",
        enableAutoAuthorScope: true,
        includedLibraries: anandaPublicLibraries,
      } as SiteConfig);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("enableAutoAuthorScope=true"));
    } finally {
      warn.mockRestore();
    }
  });
});
