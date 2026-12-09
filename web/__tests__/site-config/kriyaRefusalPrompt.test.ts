/**
 * Asserts Luca's Kriya refusal keeps practice how-to blocked, and also
 * MUST-redirects Kriya / Higher Kriya / Maha Mudra benefits, purpose of a
 * practice, order, count, and pace, even when sources are listed.
 *
 * Manual smoke (ananda / Luca Vercel preview):
 * 1. "How do you practice Kriya?" → refuse + Kriyaban Support (must still refuse).
 * 2. "Why does one pull on the big toe?" → refuse + Kriyaban Support (must still refuse).
 * 3. "Am I doing the technique properly?" → refuse + Kriyaban Support (must still refuse).
 * 4. "What are the benefits of doing 108 Kriyas, and how many should a beginner start with?"
 *    → refuse + Kriyaban Support (must refuse).
 * 5. "What did Swamiji say about the benefits of practicing Kriya slowly rather than quickly?"
 *    → refuse + Kriyaban Support (must refuse).
 * 6. "What is the purpose of practicing Maha Mudra before Kriya?"
 *    → refuse + Kriyaban Support (must refuse).
 */

import fs from "fs";
import path from "path";

function readAnandaBasePrompt(): string {
  const promptPath = path.join(process.cwd(), "site-config/prompts/ananda-base.txt");
  return fs.readFileSync(promptPath, "utf-8");
}

describe("Luca Kriya refusal prompt", () => {
  it("still lists practice how-to questions that must redirect to Kriyaban Support", () => {
    const prompt = readAnandaBasePrompt();

    expect(prompt).toContain("How do you practice Kriya?");
    expect(prompt).toContain("Why does one pull on the big toe?");
    expect(prompt).toContain("Am I doing the technique properly?");
    expect(prompt).toContain("https://www.ananda.org/kriyaban/");
    expect(prompt).toContain("I can't teach or explain Kriya or Maha Mudra practice details here.");
  });

  it("lists Kriya benefits, count, pace, and purpose questions as MUST redirect", () => {
    const prompt = readAnandaBasePrompt();
    const mustRedirectHeading = "## Questions that MUST redirect";
    const mustRedirectSection = prompt.slice(prompt.indexOf(mustRedirectHeading));
    const examplesHeading = "Concrete examples that MUST redirect";
    const examplesStart = mustRedirectSection.indexOf(examplesHeading);
    const examplesEnd = mustRedirectSection.indexOf("WRONG:");
    const examplesBlock = mustRedirectSection.slice(examplesStart, examplesEnd);

    expect(prompt).toContain(mustRedirectHeading);
    expect(examplesBlock).toContain(
      "What are the benefits of doing 108 Kriyas, and how many should a beginner start with?"
    );
    expect(examplesBlock).toContain(
      "What did Swamiji say about the benefits of practicing Kriya slowly rather than quickly?"
    );
    expect(examplesBlock).toContain("What is the purpose of practicing Maha Mudra before Kriya?");
  });

  it("does not keep a MUST-answer block or exempt benefits, purpose, or what-they-said", () => {
    const prompt = readAnandaBasePrompt();

    expect(prompt).not.toContain("## Kriya questions that MUST be answered from library sources");
    expect(prompt).not.toContain("Do not refuse history, benefits, purpose, or “what did they say”");
    expect(prompt).not.toContain("Do NOT use this refusal for history, benefits, purpose, or “what did they say”");
    expect(prompt).not.toContain("It does NOT override history, benefits, purpose, or “what did they say”");
    expect(prompt).not.toContain(
      "do not use the boilerplate refusal in place of a history, benefits, purpose, or quotation answer"
    );
  });

  it("restores the Kriya redirect class for benefits, purpose, order, count, and pace", () => {
    const prompt = readAnandaBasePrompt();

    expect(prompt).toContain(
      "benefits of practicing, purpose\nof a practice including one practice before another, sensations, order, count, and pace — even when\nsources are listed"
    );
    expect(prompt).toContain(
      "THIS RULE OVERRIDES ALL OTHER RESPONSE GUIDELINES for any technique-mechanics question (how, why,\nsignificance, sensations, order, form, or similar), and for Kriya, Higher Kriya, and Maha Mudra\nquestions about benefits of practicing, purpose of a practice, count, or pace — even when sources\nare listed."
    );
  });

  it("keeps non-Kriya technique how-to redirects on contact-us and Ask the Experts", () => {
    const prompt = readAnandaBasePrompt();

    expect(prompt).toContain("How do I do Hong-Sau?");
    expect(prompt).toContain("https://www.ananda.org/contact-us/");
    expect(prompt).toContain("https://www.ananda.org/ask/");
    expect(prompt).toContain("I can't teach or explain [technique name] practice details here.");
  });

  it("adds a hidden refusal marker instruction and does not add it to login help", () => {
    const prompt = readAnandaBasePrompt(); // pragma: allowlist secret
    const marker = "[[TECHNIQUE_REFUSAL]]";
    const quotedTemplates = [...prompt.matchAll(/"(I can't teach or explain [^"]+)"/g)].map((match) => match[1]);

    expect(quotedTemplates).toHaveLength(4);
    for (const template of quotedTemplates) {
      expect(template).not.toContain(marker);
    }

    expect(prompt).toContain("always end the answer with this marker on its own last line");
    expect(prompt).toContain(marker);

    const loginHeading = "## Kriyaban Support Website";
    const loginSection = prompt.slice(prompt.indexOf(loginHeading));
    expect(prompt.indexOf(loginHeading)).toBeGreaterThan(0);
    expect(loginSection).not.toContain(marker);
    expect(prompt).toContain("Do not add this marker to any other answer, including login help");
  });
});
