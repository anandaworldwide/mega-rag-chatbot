/** @jest-environment node */

import fs from "fs";
import path from "path";
import { getTechniqueRefusalSignal, isTechniqueRefusal } from "@/utils/server/techniqueRefusal";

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

function firstMarkdownLink(text: string): string {
  const match = text.match(/\[[^\]]*\]\(https?:\/\/[^)]+\)/);
  if (!match) {
    throw new Error("Expected a markdown link in the refusal template");
  }
  return match[0];
}

function markdownLinkForPath(text: string, pathPart: string): string {
  const match = [...text.matchAll(/\[[^\]]*\]\(https?:\/\/[^)]+\)/g)].find((item) => item[0].includes(pathPart));
  if (!match) {
    throw new Error(`Expected a markdown link that contains ${pathPart}`);
  }
  return match[0];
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

  it("sets the signal for an English refusal", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    expect(isTechniqueRefusal(kriyaWithoutSources)).toBe(true);
  });

  it("sets the signal for a Spanish refusal that keeps the redirect URL", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const spanishRefusal =
      `No puedo enseñar ni explicar los detalles de práctica de Kriya o Maha Mudra aquí. ` +
      `Para orientación, visita ${link}.`;
    expect(isTechniqueRefusal(spanishRefusal)).toBe(true);
  });

  it("sets the signal for an Italian refusal that keeps the redirect URL", () => {
    const { otherWithoutSources } = liveRefusalTemplates();
    const filled = fillTechniqueName(otherWithoutSources);
    const contactLink = markdownLinkForPath(filled, "/contact-us/");
    const askLink = markdownLinkForPath(filled, "/ask/");
    const italianRefusal =
      `Non posso insegnare né spiegare i dettagli di pratica di Hong-Sau qui. ` +
      `Per guida, ${contactLink} oppure visita ${askLink}.`;
    expect(isTechniqueRefusal(italianRefusal)).toBe(true);
  });

  it("sets the signal when a refusal opens with Dear friend, and uses a comma", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const dearFriendRefusal =
      `Dear friend, I can't teach or explain Kriya or Maha Mudra practice details here, ` +
      `including posture. For guidance, please visit ${link}.`;
    expect(dearFriendRefusal.startsWith("Dear friend,")).toBe(true);
    expect(dearFriendRefusal).toContain("practice details here,");
    expect(isTechniqueRefusal(dearFriendRefusal)).toBe(true);
  });

  it("does not set the signal for a normal answer that uses the old phrase words", () => {
    const phraseWordsAnswer =
      "I can't teach or explain the full history, and you will not find practice details here. " +
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    expect(phraseWordsAnswer).toContain("teach");
    expect(phraseWordsAnswer).toContain("explain");
    expect(phraseWordsAnswer).toContain("practice details here");
    expect(isTechniqueRefusal(phraseWordsAnswer)).toBe(false);
  });
});

describe("follow-up suggestion generation gate", () => {
  function startFollowUpSuggestions(
    isLocationQuery: boolean,
    fullResponse: string,
    generateFollowUpSuggestions: jest.Mock
  ): Promise<unknown[]> {
    let suggestionsPromise: Promise<unknown[]> = Promise.resolve([]);
    const techniqueRefusalSignal = getTechniqueRefusalSignal(fullResponse);
    if (!isLocationQuery && !techniqueRefusalSignal.isTechniqueRefusal) {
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

  it("does not run generateFollowUpSuggestions for an English technique refusal", async () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestions = await startFollowUpSuggestions(false, kriyaWithoutSources, generateFollowUpSuggestions);

    expect(generateFollowUpSuggestions).not.toHaveBeenCalled();
    expect(suggestions).toEqual([]);
  });

  it("does not run generateFollowUpSuggestions for a Spanish technique refusal", async () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const spanishRefusal =
      `No puedo enseñar ni explicar los detalles de práctica de Kriya o Maha Mudra aquí. ` +
      `Para orientación, visita ${link}.`;
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestions = await startFollowUpSuggestions(false, spanishRefusal, generateFollowUpSuggestions);

    expect(generateFollowUpSuggestions).not.toHaveBeenCalled();
    expect(suggestions).toEqual([]);
  });

  it("still can run generateFollowUpSuggestions for a normal answer that uses the old phrase words", async () => {
    const phraseWordsAnswer =
      "I can't teach or explain the full history, and you will not find practice details here. " +
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestions = await startFollowUpSuggestions(false, phraseWordsAnswer, generateFollowUpSuggestions);

    expect(generateFollowUpSuggestions).toHaveBeenCalledTimes(1);
    expect(suggestions).toEqual([{ text: "chip" }]);
  });

  it("uses the technique refusal signal at the makechain follow-up gate", () => {
    const makechainSource = fs.readFileSync(path.join(process.cwd(), "src/utils/server/makechain.ts"), "utf-8");
    expect(makechainSource).toContain("const techniqueRefusalSignal = getTechniqueRefusalSignal(fullResponse);");
    expect(makechainSource).toContain("if (!isLocationQuery && !techniqueRefusalSignal.isTechniqueRefusal)");
  });

  it("does not class answers from an English prefix or a fixed English phrase", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/utils/server/techniqueRefusal.ts"), "utf-8");
    expect(source).not.toContain("I can't teach or explain");
    expect(source).not.toContain("practice details here.");
  });
});
