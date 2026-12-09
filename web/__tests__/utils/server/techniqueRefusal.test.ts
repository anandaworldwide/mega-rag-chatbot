/** @jest-environment node */

import fs from "fs";
import path from "path";
import {
  TechniqueRefusalStreamFilter,
  TECHNIQUE_REFUSAL_MARKER,
  TECHNIQUE_REFUSAL_SITE_ID,
} from "@/utils/server/techniqueRefusal";

function refusalSignal(text: string, siteId: string | null = TECHNIQUE_REFUSAL_SITE_ID): boolean {
  const filter = new TechniqueRefusalStreamFilter(siteId);
  filter.consumeComplete(text);
  return filter.isTechniqueRefusal();
}

function visibleAnswer(text: string, siteId: string | null = TECHNIQUE_REFUSAL_SITE_ID): string {
  const filter = new TechniqueRefusalStreamFilter(siteId);
  return filter.consumeComplete(text);
}

function readAnandaBasePrompt(): string {
  const promptPath = path.join(process.cwd(), "site-config/prompts", `${TECHNIQUE_REFUSAL_SITE_ID}-base.txt`);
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
    throw new Error(
      `Expected four live refusal templates in ${TECHNIQUE_REFUSAL_SITE_ID}-base.txt, found ${JSON.stringify(templates)}`
    );
  }

  expect(templates).toHaveLength(4);
  return {
    kriyaWithSources: withRefusalMarker(kriyaWithSources),
    kriyaWithoutSources: withRefusalMarker(kriyaWithoutSources),
    otherWithSources: withRefusalMarker(otherWithSources),
    otherWithoutSources: withRefusalMarker(otherWithoutSources),
  };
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

function withRefusalMarker(text: string): string {
  return `${text.replace(/\s*$/, "")}\n\n${TECHNIQUE_REFUSAL_MARKER}`;
}

function streamChunks(
  chunks: string[],
  siteId: string | null = TECHNIQUE_REFUSAL_SITE_ID
): { visible: string; streamed: string[]; isTechniqueRefusal: boolean } {
  const filter = new TechniqueRefusalStreamFilter(siteId);
  const streamed: string[] = [];
  for (const chunk of chunks) {
    const out = filter.push(chunk);
    if (out) {
      streamed.push(out);
    }
  }
  const leftover = filter.finish();
  if (leftover) {
    streamed.push(leftover);
  }
  return { visible: streamed.join(""), streamed, isTechniqueRefusal: filter.isTechniqueRefusal() };
}

describe("isTechniqueRefusal", () => {
  it("returns true for the live Kriya refusal template with the sources sentence", () => {
    const { kriyaWithSources } = liveRefusalTemplates();
    expect(kriyaWithSources).toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(refusalSignal(kriyaWithSources)).toBe(true);
  });

  it("returns true for the live Kriya refusal template without the sources sentence", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    expect(refusalSignal(kriyaWithoutSources)).toBe(true);
  });

  it("returns true for the live other-technique refusal with Hong-Sau and the sources sentence", () => {
    const { otherWithSources } = liveRefusalTemplates();
    expect(otherWithSources).toContain("[technique name]");
    expect(refusalSignal(fillTechniqueName(otherWithSources))).toBe(true);
  });

  it("returns true for the live other-technique refusal with Hong-Sau without the sources sentence", () => {
    const { otherWithoutSources } = liveRefusalTemplates();
    expect(otherWithoutSources).toContain("[technique name]");
    expect(refusalSignal(fillTechniqueName(otherWithoutSources))).toBe(true);
  });

  it("returns false for a counted breathing answer that is not a technique refusal", () => {
    const countedBreathingAnswer =
      "Counted breathing is a simple way to settle attention. Sit upright, breathe naturally, and count each exhalation from one to ten, then begin again. This practice is available to anyone.";
    expect(countedBreathingAnswer.startsWith("I can't teach or explain")).toBe(false);
    expect(refusalSignal(countedBreathingAnswer)).toBe(false);
  });

  it("returns false for a normal high-level history answer", () => {
    const historyAnswer =
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    expect(refusalSignal(historyAnswer)).toBe(false);
  });

  it("sets the signal for an English refusal", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    expect(refusalSignal(kriyaWithoutSources)).toBe(true);
  });

  it("sets the signal for a Spanish refusal that uses the marker", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const spanishRefusal = withRefusalMarker(
      `No puedo enseñar ni explicar los detalles de práctica de Kriya o Maha Mudra aquí. ` +
        `Para orientación, visita ${link}.`
    );
    expect(refusalSignal(spanishRefusal)).toBe(true);
  });

  it("sets the signal for an Italian refusal that uses the marker", () => {
    const { otherWithoutSources } = liveRefusalTemplates();
    const filled = fillTechniqueName(otherWithoutSources);
    const contactLink = markdownLinkForPath(filled, "/contact-us/");
    const askLink = markdownLinkForPath(filled, "/ask/");
    const italianRefusal = withRefusalMarker(
      `Non posso insegnare né spiegare i dettagli di pratica di Hong-Sau qui. ` +
        `Per guida, ${contactLink} oppure visita ${askLink}.`
    );
    expect(refusalSignal(italianRefusal)).toBe(true);
  });

  it("sets the signal when a refusal opens with Dear friend, and uses a comma", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const dearFriendRefusal = withRefusalMarker(
      `Dear friend, I can't teach or explain Kriya or Maha Mudra practice details here, ` +
        `including posture. For guidance, please visit ${link}.`
    );
    expect(dearFriendRefusal.startsWith("Dear friend,")).toBe(true);
    expect(dearFriendRefusal).toContain("practice details here,");
    expect(refusalSignal(dearFriendRefusal)).toBe(true);
  });

  it("does not set the signal for a normal answer that uses the old phrase words", () => {
    const phraseWordsAnswer =
      "I can't teach or explain the full history, and you will not find practice details here. " +
      "Kriya Yoga is an advanced path that is received by initiation. Master taught meditation for God-realization.";
    expect(phraseWordsAnswer).toContain("teach");
    expect(phraseWordsAnswer).toContain("explain");
    expect(phraseWordsAnswer).toContain("practice details here");
    expect(refusalSignal(phraseWordsAnswer)).toBe(false);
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
    expect(refusalSignal(publicAnswer, publicSiteId)).toBe(false);
  });

  it("does not set the signal for a Luca login-help answer that links kriyaban without the marker", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const link = firstMarkdownLink(kriyaWithoutSources);
    const loginHelp =
      "1. Go to the site and click Log In in the upper right corner.\n" +
      "2. Enter your username and password from your online courses account.\n" +
      "3. On your personal account page, click the Kriya Yoga button.\n" +
      "4. Open the Kriyaban Support Website from the link under Your access.\n" +
      `You may also open ${link}.`;
    expect(loginHelp).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(refusalSignal(loginHelp)).toBe(false);
  });
});

describe("marker strip", () => {
  it("removes the marker from saved Luca refusal text", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const visible = visibleAnswer(kriyaWithoutSources);
    expect(refusalSignal(kriyaWithoutSources)).toBe(true);
    expect(visible).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(visible).toContain("I can't teach or explain Kriya or Maha Mudra practice details here.");
  });

  it("does not strip the marker on another site", () => {
    const marked = withRefusalMarker("A normal jairam answer.");
    expect(visibleAnswer(marked, "jairam")).toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(refusalSignal(marked, "jairam")).toBe(false);
  });

  it("keeps one newline when a marker sits in the middle of text", () => {
    const visible = visibleAnswer(`Part A.\n\n${TECHNIQUE_REFUSAL_MARKER}\n\nPart B.`);
    expect(visible).toBe("Part A.\nPart B.");
    expect(refusalSignal(`Part A.\n\n${TECHNIQUE_REFUSAL_MARKER}\n\nPart B.`)).toBe(true);
  });

  it("keeps one space when a middle marker has no newline", () => {
    const visible = visibleAnswer(`Part A. ${TECHNIQUE_REFUSAL_MARKER} Part B.`);
    expect(visible).toBe("Part A. Part B.");
  });

  it("drops extra trailing newline when the marker is at the end", () => {
    const visible = visibleAnswer(`Part A.\n\n${TECHNIQUE_REFUSAL_MARKER}\n`);
    expect(visible).toBe("Part A.");
  });

  it("strips a repeated marker in the middle and keeps one separator", () => {
    const visible = visibleAnswer(
      `Part A.\n\n${TECHNIQUE_REFUSAL_MARKER}\n\n${TECHNIQUE_REFUSAL_MARKER}\n\nPart B.`
    );
    expect(visible).toBe("Part A.\nPart B.");
  });

  it("strips a repeated marker at the end without a trailing newline", () => {
    const visible = visibleAnswer(`Part A.\n\n${TECHNIQUE_REFUSAL_MARKER}\n\n${TECHNIQUE_REFUSAL_MARKER}`);
    expect(visible).toBe("Part A.");
  });

  it("strips a bold-wrapped marker", () => {
    const visible = visibleAnswer(`Part A.\n\n**${TECHNIQUE_REFUSAL_MARKER}**`);
    expect(visible).toBe("Part A.");
    expect(refusalSignal(`Part A.\n\n**${TECHNIQUE_REFUSAL_MARKER}**`)).toBe(true);
  });

  it("strips a backtick-wrapped marker", () => {
    const visible = visibleAnswer(`Part A.\n\n\`${TECHNIQUE_REFUSAL_MARKER}\``);
    expect(visible).toBe("Part A.");
    expect(refusalSignal(`Part A.\n\n\`${TECHNIQUE_REFUSAL_MARKER}\``)).toBe(true);
  });

  it("strips a marker without case sensitivity", () => {
    const visible = visibleAnswer("Part A.\n\n[[technique_refusal]]");
    expect(visible).toBe("Part A.");
    expect(refusalSignal("Part A.\n\n[[technique_refusal]]")).toBe(true);
  });
});

describe("TechniqueRefusalStreamFilter", () => {
  it("hides the marker in streamed and final text and sets the signal", () => {
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const result = streamChunks([kriyaWithoutSources]);
    expect(result.isTechniqueRefusal).toBe(true);
    expect(result.visible).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(result.streamed.join("")).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(result.visible).toContain("I can't teach or explain Kriya or Maha Mudra practice details here.");
  });

  it("removes a marker that is split across two or more stream chunks", () => {
    const prefix = "I can't teach or explain Kriya or Maha Mudra practice details here. For guidance, please visit the support page.";
    const marker = `\n${TECHNIQUE_REFUSAL_MARKER}`;
    const chunks = [prefix, marker.slice(0, 4), marker.slice(4, 12), marker.slice(12)];
    expect(chunks.join("")).toBe(`${prefix}${marker}`);
    const result = streamChunks(chunks);
    expect(result.isTechniqueRefusal).toBe(true);
    expect(result.visible).toBe(prefix);
    expect(result.streamed.join("")).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(result.streamed.some((chunk) => chunk.includes("["))).toBe(false);
  });

  it("flushes a held prefix when the next chunk is not the marker", () => {
    const result = streamChunks(["See [", "Kriyaban Support](https://example.com/kriyaban/)."]);
    expect(result.isTechniqueRefusal).toBe(false);
    expect(result.visible).toBe("See [Kriyaban Support](https://example.com/kriyaban/).");
  });

  it("does not treat the marker as a refusal on another site", () => {
    const marked = withRefusalMarker("A normal jairam answer with a contact-us link.");
    const result = streamChunks([marked.slice(0, 12), marked.slice(12)], "jairam");
    expect(result.isTechniqueRefusal).toBe(false);
    expect(result.visible).toContain(TECHNIQUE_REFUSAL_MARKER);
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
    const filter = new TechniqueRefusalStreamFilter(siteId);
    filter.consumeComplete(fullResponse);
    if (!isLocationQuery && !filter.isTechniqueRefusal()) {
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
    const spanishRefusal = withRefusalMarker(
      `No puedo enseñar ni explicar los detalles de práctica de Kriya o Maha Mudra aquí. ` +
        `Para orientación, visita ${link}.`
    );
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

  it("still can run generateFollowUpSuggestions for a Luca answer with contact-us, Ask the Experts, or kriyaban links", async () => {
    const publicPrompt = readPublicSitePrompt();
    const { kriyaWithoutSources } = liveRefusalTemplates();
    const contactLink = markdownLinkForExactPath(publicPrompt, "/contact-us/");
    const askLink = markdownLinkForExactPath(publicPrompt, "/ask/");
    const kriyaLink = firstMarkdownLink(kriyaWithoutSources);
    const normalAnswer =
      `For private guidance, please ${contactLink}. For public questions, you can visit ${askLink}. ` +
      `Initiates may also open ${kriyaLink}.`;
    expect(normalAnswer).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestions = await startFollowUpSuggestions(false, normalAnswer, generateFollowUpSuggestions);

    expect(generateFollowUpSuggestions).toHaveBeenCalledTimes(1);
    expect(suggestions).toEqual([{ text: "chip" }]);
  });

  it("still can run generateFollowUpSuggestions when another site emits the marker", async () => {
    const marked = withRefusalMarker("A normal jairam answer.");
    const generateFollowUpSuggestions = jest.fn().mockResolvedValue([{ text: "chip" }]);

    const suggestions = await startFollowUpSuggestions(false, marked, generateFollowUpSuggestions, "jairam");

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

  it("uses the technique refusal stream filter at the makechain follow-up gate", () => {
    const makechainSource = fs.readFileSync(path.join(process.cwd(), "src/utils/server/makechain.ts"), "utf-8");
    expect(makechainSource).toContain("new TechniqueRefusalStreamFilter(siteConfig?.siteId)");
    expect(makechainSource).toContain("techniqueRefusalFilter.isTechniqueRefusal()");
    expect(makechainSource).toContain("if (!isLocationQuery && !techniqueRefusalSignal.isTechniqueRefusal)");
    expect(makechainSource).toContain("emitVisibleAnswerToken");
    expect(makechainSource).toContain("flushTechniqueRefusalHoldback");
    expect(makechainSource).toContain("replaceVisibleAnswer");
  });

  it("does not class answers from an English prefix, a fixed English phrase, a host, or a URL path", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/utils/server/techniqueRefusal.ts"), "utf-8");
    expect(source).not.toContain("I can't teach or explain");
    expect(source).not.toContain("practice details here.");
    expect(source).not.toContain("redirect.pathname");
    expect(source).not.toContain("/kriyaban/");
    expect(source).not.toContain("/contact-us/");
    expect(source).toContain("TECHNIQUE_REFUSAL_MARKER");
  });
});
