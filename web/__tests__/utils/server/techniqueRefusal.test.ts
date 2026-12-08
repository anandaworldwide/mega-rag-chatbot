/** @jest-environment node */

import fs from "fs";
import path from "path";
import {
  getTechniqueRefusalSignal,
  isTechniqueRefusal,
  TECHNIQUE_REFUSAL_SITE_ID,
} from "@/utils/server/techniqueRefusal";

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

function readPublicSitePrompt(): string {
  const promptPath = path.join(
    process.cwd(),
    "site-config/prompts",
    `${TECHNIQUE_REFUSAL_SITE_ID}-public-base.txt`
  );
  return fs.readFileSync(promptPath, "utf-8");
}

function markdownHref(markdownLink: string): URL {
  const match = markdownLink.match(/\((https?:\/\/[^)]+)\)/);
  if (!match) {
    throw new Error(`Expected a markdown href in ${markdownLink}`);
  }
  return new URL(match[1]);
}

function markdownLinkForExactPath(text: string, exactPath: string): string {
  const expected = exactPath.endsWith("/") ? exactPath : `${exactPath}/`;
  const match = [...text.matchAll(/\[[^\]]*\]\(https?:\/\/[^)]+\)/g)].find((item) => {
    try {
      const parsed = markdownHref(item[0]);
      const pathname = parsed.pathname.endsWith("/") ? parsed.pathname : `${parsed.pathname}/`;
      return pathname === expected;
    } catch {
      return false;
    }
  });
  if (!match) {
    throw new Error(`Expected a markdown link whose path is ${exactPath}`);
  }
  return match[0];
}

function markdownLinkForAskArticle(text: string): string {
  const match = [...text.matchAll(/\[[^\]]*\]\(https?:\/\/[^)]+\)/g)].find((item) => {
    try {
      const parsed = markdownHref(item[0]);
      const pathname = parsed.pathname.endsWith("/") ? parsed.pathname : `${parsed.pathname}/`;
      return pathname.startsWith("/ask/") && pathname !== "/ask/";
    } catch {
      return false;
    }
  });
  if (!match) {
    throw new Error("Expected a markdown link whose path is /ask/<article>/");
  }
  return match[0];
}

function withOtherHost(markdownLink: string, hostname = "example.com"): string {
  const parsed = markdownHref(markdownLink);
  parsed.hostname = hostname;
  const labelEnd = markdownLink.indexOf("]");
  const label = markdownLink.slice(1, labelEnd);
  return `[${label}](${parsed.href})`;
}

describe("isTechniqueRefusal", () => {
  it("returns true for the live Kriya refusal template with the sources sentence", () => {
    const { kriyaWithSources } = liveRefusalTemplates();
    expect(isTechniqueRefusal(kriyaWithSources, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("returns true for the live Kriya refusal template without the sources sentence", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    expect(isTechniqueRefusal(kriyaWithoutSources, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("returns true for the live other-technique refusal with Hong-Sau and the sources sentence", () => {
    const { otherWithSources } = liveRefusalTemplates();
    expect(otherWithSources).toContain("[technique name]");
    expect(isTechniqueRefusal(fillTechniqueName(otherWithSources), TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("returns true for the live other-technique refusal with Hong-Sau without the sources sentence", () => {
    const { otherWithoutSources } = liveRefusalTemplates();
    expect(otherWithoutSources).toContain("[technique name]");
    expect(isTechniqueRefusal(fillTechniqueName(otherWithoutSources), TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("returns false for a counted breathing answer that is not a technique refusal", () => {
    const countedBreathingAnswer =
      "Counted breathing is a simple way to settle attention. Sit upright, breathe naturally, and count each exhalation from one to ten, then begin again. This practice is available to anyone.";
    expect(countedBreathingAnswer.startsWith("I can't teach or explain")).toBe(false);
    expect(isTechniqueRefusal(countedBreathingAnswer, TECHNIQUE_REFUSAL_SITE_ID)).toBe(false);
  });

  it("returns false for a normal high-level history answer", () => {
    const historyAnswer =
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    expect(isTechniqueRefusal(historyAnswer, TECHNIQUE_REFUSAL_SITE_ID)).toBe(false);
  });

  it("sets the signal for an English refusal", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    expect(isTechniqueRefusal(kriyaWithoutSources, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("sets the signal for a Spanish refusal that keeps the redirect URL", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const spanishRefusal =
      `No puedo enseñar ni explicar los detalles de práctica de Kriya o Maha Mudra aquí. ` +
      `Para orientación, visita ${link}.`;
    expect(isTechniqueRefusal(spanishRefusal, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("sets the signal for an Italian refusal that keeps the redirect URL", () => {
    const { otherWithoutSources } = liveRefusalTemplates();
    const filled = fillTechniqueName(otherWithoutSources);
    const contactLink = markdownLinkForPath(filled, "/contact-us/");
    const askLink = markdownLinkForPath(filled, "/ask/");
    const italianRefusal =
      `Non posso insegnare né spiegare i dettagli di pratica di Hong-Sau qui. ` +
      `Per guida, ${contactLink} oppure visita ${askLink}.`;
    expect(isTechniqueRefusal(italianRefusal, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("sets the signal when a refusal opens with Dear friend, and uses a comma", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const dearFriendRefusal =
      `Dear friend, I can't teach or explain Kriya or Maha Mudra practice details here, ` +
      `including posture. For guidance, please visit ${link}.`;
    expect(dearFriendRefusal.startsWith("Dear friend,")).toBe(true);
    expect(dearFriendRefusal).toContain("practice details here,");
    expect(isTechniqueRefusal(dearFriendRefusal, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });

  it("does not set the signal for a normal answer that uses the old phrase words", () => {
    const phraseWordsAnswer =
      "I can't teach or explain the full history, and you will not find practice details here. " +
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    expect(phraseWordsAnswer).toContain("teach");
    expect(phraseWordsAnswer).toContain("explain");
    expect(phraseWordsAnswer).toContain("practice details here");
    expect(isTechniqueRefusal(phraseWordsAnswer, TECHNIQUE_REFUSAL_SITE_ID)).toBe(false);
  });

  it("does not set the signal for a public-site style normal answer with contact-us and Ask the Experts", () => {
    const publicPrompt = readPublicSitePrompt();
    const contactLink = markdownLinkForExactPath(publicPrompt, "/contact-us/");
    const askLink = markdownLinkForExactPath(publicPrompt, "/ask/");
    expect(markdownHref(contactLink).pathname.replace(/\/?$/, "/")).toBe("/contact-us/");
    expect(markdownHref(askLink).pathname.replace(/\/?$/, "/")).toBe("/ask/");
    const publicAnswer =
      `For private guidance, please ${contactLink}. For public questions, you can visit ${askLink}.`;
    const publicSiteId = `${TECHNIQUE_REFUSAL_SITE_ID}-public`;
    expect(isTechniqueRefusal(publicAnswer, publicSiteId)).toBe(false);
  });

  it("does not count an /ask/<article>/ link as the Ask the Experts redirect", () => {
    const publicPrompt = readPublicSitePrompt();
    const contactLink = markdownLinkForExactPath(publicPrompt, "/contact-us/");
    const articleLink = markdownLinkForAskArticle(publicPrompt);
    const articlePath = markdownHref(articleLink).pathname;
    expect(articlePath.replace(/\/?$/, "/")).not.toBe("/ask/");
    const answer = `For private guidance, please ${contactLink}. See also ${articleLink}.`;
    expect(isTechniqueRefusal(answer, TECHNIQUE_REFUSAL_SITE_ID)).toBe(false);
  });

  it("does not count the same paths on a different host", () => {
    const { kriyaWithoutSources, otherWithoutSources } = liveRefusalTemplates();
    const kriyaLink = withOtherHost(firstMarkdownLink(kriyaWithoutSources));
    expect(markdownHref(kriyaLink).hostname).toBe("example.com");
    expect(isTechniqueRefusal(`Please visit ${kriyaLink}.`, TECHNIQUE_REFUSAL_SITE_ID)).toBe(false);

    const filled = fillTechniqueName(otherWithoutSources);
    const contactLink = withOtherHost(markdownLinkForExactPath(filled, "/contact-us/"));
    const askLink = withOtherHost(markdownLinkForExactPath(filled, "/ask/"));
    const otherHostAnswer = `For guidance, please ${contactLink} or visit ${askLink}.`;
    expect(isTechniqueRefusal(otherHostAnswer, TECHNIQUE_REFUSAL_SITE_ID)).toBe(false);
  });

  it("pins kriyaban login-help as a refusal because it uses the same exact URL as the refusal template", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const loginHelp =
      "1. Go to the site and click Log In in the upper right corner.\n" +
      "2. Enter your username and password from your online courses account.\n" +
      "3. On your personal account page, click the Kriya Yoga button.\n" +
      "4. Open the Kriyaban Support Website from the link under Your access.\n" +
      `You may also open ${link}.`;
    expect(isTechniqueRefusal(loginHelp, TECHNIQUE_REFUSAL_SITE_ID)).toBe(true);
  });
});

describe("follow-up suggestion generation gate", () => {
  function startFollowUpSuggestions(
    isLocationQuery: boolean,
    fullResponse: string,
    generateFollowUpSuggestions: jest.Mock,
    siteId: string | null = TECHNIQUE_REFUSAL_SITE_ID
  ): Promise<unknown[]> {
    let suggestionsPromise: Promise<unknown[]> = Promise.resolve([]);
    const techniqueRefusalSignal = getTechniqueRefusalSignal(fullResponse, siteId);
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

  it("still can run generateFollowUpSuggestions for a public-site style normal answer", async () => {
    const publicPrompt = readPublicSitePrompt();
    const contactLink = markdownLinkForExactPath(publicPrompt, "/contact-us/");
    const askLink = markdownLinkForExactPath(publicPrompt, "/ask/");
    const publicAnswer =
      `For private guidance, please ${contactLink}. For public questions, you can visit ${askLink}.`;
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);
    const publicSiteId = `${TECHNIQUE_REFUSAL_SITE_ID}-public`;

    const suggestions = await startFollowUpSuggestions(
      false,
      publicAnswer,
      generateFollowUpSuggestions,
      publicSiteId
    );

    expect(generateFollowUpSuggestions).toHaveBeenCalledTimes(1);
    expect(suggestions).toEqual([{ text: "chip" }]);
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
    expect(makechainSource).toContain(
      "const techniqueRefusalSignal = getTechniqueRefusalSignal(fullResponse, siteConfig?.siteId);"
    );
    expect(makechainSource).toContain("if (!isLocationQuery && !techniqueRefusalSignal.isTechniqueRefusal)");
  });

  it("does not class answers from an English prefix or a fixed English phrase", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/utils/server/techniqueRefusal.ts"), "utf-8");
    expect(source).not.toContain("I can't teach or explain");
    expect(source).not.toContain("practice details here.");
    expect(source).toContain("redirect.pathname === expectedPath");
  });
});
