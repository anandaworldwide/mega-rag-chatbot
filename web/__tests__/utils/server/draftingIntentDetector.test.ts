/** @jest-environment node */

import { isDraftingOrTranslationQuery } from "@/utils/server/draftingIntentDetector";

describe("isDraftingOrTranslationQuery", () => {
  it("detects a translate-this request", () => {
    expect(isDraftingOrTranslationQuery("Please translate this into Italian: Buona festa.")).toBe(true);
  });

  it("detects a Guna Chart translation request", () => {
    expect(isDraftingOrTranslationQuery("Translate the Guna Chart into Italian")).toBe(true);
  });

  it("detects email rewrite and reply requests that mention an author", () => {
    expect(
      isDraftingOrTranslationQuery("Rewrite this email from Asha Nayaswami about the festival schedule")
    ).toBe(true);
    expect(isDraftingOrTranslationQuery("Please reply to this email: Dear Asha, can you come Tuesday?")).toBe(
      true
    );
  });

  it("detects invitation and birthday-line drafts", () => {
    expect(isDraftingOrTranslationQuery("Draft an invitation to the Portland center gathering")).toBe(true);
    expect(isDraftingOrTranslationQuery("Write a birthday line for Devi")).toBe(true);
  });

  it("does not treat library questions about writings or translations as drafts", () => {
    expect(isDraftingOrTranslationQuery("What did Yogananda write about devotion?")).toBe(false);
    expect(isDraftingOrTranslationQuery("Did SK write about Kriya yoga?")).toBe(false);
    expect(isDraftingOrTranslationQuery("How did Yogananda translate the Bhagavad Gita?")).toBe(false);
    expect(isDraftingOrTranslationQuery("What is meditation?")).toBe(false);
    expect(isDraftingOrTranslationQuery("Write a class outline about kriya")).toBe(false);
    expect(isDraftingOrTranslationQuery("Where is the nearest Ananda center?")).toBe(false);
  });

  it("does not treat a catalog translation lookup as drafting", () => {
    expect(
      isDraftingOrTranslationQuery("Is there an Italian translation of Autobiography of a Yogi?")
    ).toBe(false);
  });

  it("does not treat answer-this-question teaching requests as drafting", () => {
    expect(
      isDraftingOrTranslationQuery("Please answer this question: what did Master say about fear?")
    ).toBe(false);
  });

  it("does not treat how-should-I-reply teaching questions as drafts", () => {
    expect(isDraftingOrTranslationQuery("How should I reply to criticism, according to Master?")).toBe(
      false
    );
  });

  it("does not treat a library question about a reply as drafting", () => {
    expect(isDraftingOrTranslationQuery("What is Yogananda's reply to doubters?")).toBe(false); // pragma: allowlist secret
  });

  it("does not treat a note about a teaching as drafting", () => {
    expect(isDraftingOrTranslationQuery("Write a note about what Swami said on joy")).toBe(false);
  });

  it("detects reply to this email as drafting", () => {
    expect(isDraftingOrTranslationQuery("Reply to this email from Asha: Can you come Tuesday?")).toBe(true);
  });
});
