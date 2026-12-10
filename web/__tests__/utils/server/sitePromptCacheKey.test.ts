/** @jest-environment node */

import { resolveSitePromptCacheKey } from "@/utils/server/sitePromptCacheKey";
import { buildVariableHumanMessage, stripVariablePromptPlaceholders } from "@/utils/server/ttfbMetrics";

describe("stable site prompt-cache key", () => {
  test("uses the site id and stays the same across dates", () => {
    const monday = resolveSitePromptCacheKey("ananda-public");
    const tuesday = resolveSitePromptCacheKey("ananda-public");
    expect(monday).toBe("ananda-public");
    expect(tuesday).toBe(monday);
    expect(monday).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{2,4}/);
  });

  test("shared prefix drops the date line; the variable human part holds it", () => {
    const monday = new Date("2026-12-07T12:00:00Z");
    const tuesday = new Date("2026-12-08T12:00:00Z");
    const templateMonday = `Rules here.\nToday's date is ${monday.toLocaleDateString()}.\n# Context\n{context}\n`;
    const templateTuesday = `Rules here.\nToday's date is ${tuesday.toLocaleDateString()}.\n# Context\n{context}\n`;

    const prefixMonday = stripVariablePromptPlaceholders(templateMonday);
    const prefixTuesday = stripVariablePromptPlaceholders(templateTuesday);
    expect(prefixMonday).toBe(prefixTuesday);
    expect(prefixMonday).toContain("Rules here.");
    expect(prefixMonday).not.toMatch(/Today's date is /);

    const humanMonday = buildVariableHumanMessage({
      context: "doc",
      chatHistory: "",
      question: "What is karma?",
      activeFiltersSummary: "none",
      now: monday,
    });
    const humanTuesday = buildVariableHumanMessage({
      context: "doc",
      chatHistory: "",
      question: "What is karma?",
      activeFiltersSummary: "none",
      now: tuesday,
    });
    expect(humanMonday).toContain(`Today's date is ${monday.toLocaleDateString()}.`);
    expect(humanTuesday).toContain(`Today's date is ${tuesday.toLocaleDateString()}.`);
    expect(humanMonday).not.toBe(humanTuesday);
  });
});
