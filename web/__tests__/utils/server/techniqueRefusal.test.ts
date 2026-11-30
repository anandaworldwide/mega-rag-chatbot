/** @jest-environment node */

import fs from "fs";
import path from "path";
import { isTechniqueRefusal } from "@/utils/server/techniqueRefusal";

function readAnandaBasePrompt(): string {
  const promptPath = path.join(process.cwd(), "site-config/prompts/ananda-base.txt");
  return fs.readFileSync(promptPath, "utf-8");
}

function extractQuotedRefusalTemplates(prompt: string): string[] {
  return [...prompt.matchAll(/"(I can't teach or explain [^"]+)"/g)].map((match) => match[1]);
}

function liveRefusalTemplates(): {
  kriyaWithSources: string;
  kriyaWithoutSources: string;
  otherWithSources: string;
  otherWithoutSources: string;
} {
  const templates = extractQuotedRefusalTemplates(readAnandaBasePrompt());
  const kriyaWithSources = templates.find(
    (text) => text.includes("Kriya or Maha Mudra") && text.includes("When related library sources")
  );
  const kriyaWithoutSources = templates.find(
    (text) => text.includes("Kriya or Maha Mudra") && !text.includes("When related library sources")
  );
  const otherWithSources = templates.find(
    (text) => text.includes("[technique name]") && text.includes("When related library sources")
  );
  const otherWithoutSources = templates.find(
    (text) => text.includes("[technique name]") && !text.includes("When related library sources")
  );

  if (!kriyaWithSources || !kriyaWithoutSources || !otherWithSources || !otherWithoutSources) {
    throw new Error(`Expected four live refusal templates in ananda-base.txt, found ${JSON.stringify(templates)}`);
  }

  expect(templates).toHaveLength(4);
  return { kriyaWithSources, kriyaWithoutSources, otherWithSources, otherWithoutSources };
}

function fillTechniqueName(template: string, techniqueName = "Hong-Sau"): string {
  return template.replaceAll("[technique name]", techniqueName);
}

describe("isTechniqueRefusal", () => {
  it("returns true for the live Kriya refusal template with the sources sentence", () => {
    const { kriyaWithSources } = liveRefusalTemplates();
    expect(isTechniqueRefusal(kriyaWithSources)).toBe(true);
  });

  it("returns true for the live Kriya refusal template without the sources sentence", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    expect(isTechniqueRefusal(kriyaWithoutSources)).toBe(true);
  });

  it("returns true for the live other-technique refusal with Hong-Sau and the sources sentence", () => {
    const { otherWithSources } = liveRefusalTemplates();
    expect(otherWithSources).toContain("[technique name]");
    expect(isTechniqueRefusal(fillTechniqueName(otherWithSources))).toBe(true);
  });

  it("returns true for the live other-technique refusal with Hong-Sau without the sources sentence", () => {
    const { otherWithoutSources } = liveRefusalTemplates();
    expect(otherWithoutSources).toContain("[technique name]");
    expect(isTechniqueRefusal(fillTechniqueName(otherWithoutSources))).toBe(true);
  });

  it("returns false for a counted breathing answer that is not a technique refusal", () => {
    const countedBreathingAnswer =
      "Counted breathing is a simple way to settle attention. Sit upright, breathe naturally, and count each exhalation from one to ten, then begin again. This practice is available to anyone.";
    expect(countedBreathingAnswer.startsWith("I can't teach or explain")).toBe(false);
    expect(isTechniqueRefusal(countedBreathingAnswer)).toBe(false);
  });

  it("returns false for a normal high-level history answer", () => {
    const historyAnswer =
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    expect(isTechniqueRefusal(historyAnswer)).toBe(false);
  });
});

describe("follow-up suggestion generation gate", () => {
  function startFollowUpSuggestions(
    isLocationQuery: boolean,
    fullResponse: string,
    generateFollowUpSuggestions: jest.Mock
  ): Promise<unknown[]> {
    let suggestionsPromise: Promise<unknown[]> = Promise.resolve([]);
    if (!isLocationQuery && !isTechniqueRefusal(fullResponse)) {
      suggestionsPromise = generateFollowUpSuggestions();
    }
    return suggestionsPromise;
  }

  it("does not run generateFollowUpSuggestions for a streamed technique refusal", async () => {
    const { kriyaWithSources } = liveRefusalTemplates();
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestionsPromise = startFollowUpSuggestions(false, kriyaWithSources, generateFollowUpSuggestions);
    const suggestions = await suggestionsPromise;

    expect(generateFollowUpSuggestions).not.toHaveBeenCalled();
    expect(suggestions).toEqual([]);
  });

  it("still can run generateFollowUpSuggestions for a counted breathing answer that is not a location query", async () => {
    const countedBreathingAnswer =
      "Counted breathing is a simple way to settle attention. Sit upright, breathe naturally, and count each exhalation from one to ten, then begin again. This practice is available to anyone.";
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestionsPromise = startFollowUpSuggestions(false, countedBreathingAnswer, generateFollowUpSuggestions);
    const suggestions = await suggestionsPromise;

    expect(generateFollowUpSuggestions).toHaveBeenCalledTimes(1);
    expect(suggestions).toEqual([{ text: "chip" }]);
  });

  it("uses isTechniqueRefusal(fullResponse) at the makechain follow-up gate", () => {
    const makechainSource = fs.readFileSync(path.join(process.cwd(), "src/utils/server/makechain.ts"), "utf-8");
    expect(makechainSource).toContain("if (!isLocationQuery && !isTechniqueRefusal(fullResponse))");
  });
});
