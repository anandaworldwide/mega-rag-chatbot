/**
 * @jest-environment node
 *
 * Attribution lines name a work. Quotation marks belong only on body text
 * copied from a retrieved source. Titles in attribution lines must not
 * keep quotation marks.
 */

import {
  isQuoteAttributionLine,
  stripQuotedTitlesFromAttributionLines,
} from "../../../src/utils/server/quoteAttribution";
import { finalizeRetrievalUserAnswer } from "../../../src/utils/server/tools/retrievalTools";

function quotedAnswer(body: string, attribution: string): string {
  return ["# Quotes", body, attribution].join("\n");
}

describe("quote attribution lines", () => {
  it("does not keep quotation marks on a show title in an attribution line", () => {
    const answer = quotedAnswer(
      '"Happiness is a state of consciousness."',
      '— "The Good Life" with Jesse Dylan, 1/12/2011'
    );

    const result = finalizeRetrievalUserAnswer({
      answerText: answer,
      afterRetrievalAttempt: true,
    });

    expect(result.usedFallback).toBe(false);
    expect(result.text).toContain('"Happiness is a state of consciousness."');
    expect(result.text).toContain("— The Good Life with Jesse Dylan, 1/12/2011");
    expect(result.text).not.toContain('— "The Good Life"');
  });

  it("does not keep quotation marks on a series title in an attribution line", () => {
    const answer = quotedAnswer(
      '"Happiness is a state of consciousness."',
      '— "Lessons in Happiness"'
    );

    const result = stripQuotedTitlesFromAttributionLines(answer);

    expect(result).toContain('"Happiness is a state of consciousness."');
    expect(result).toContain("— Lessons in Happiness");
    expect(result).not.toContain('— "Lessons in Happiness"');
  });

  it("does not keep quotation marks on a title with a person name in an attribution line", () => {
    const answer = quotedAnswer(
      '"Happiness is a state of consciousness."',
      '— "The Good Life" with Jesse Dylan'
    );

    const result = stripQuotedTitlesFromAttributionLines(answer);

    expect(result).toContain("— The Good Life with Jesse Dylan");
    expect(result).not.toContain('— "The Good Life"');
  });

  it("does not keep quotation marks on a title with a date in an attribution line", () => {
    const answer = quotedAnswer(
      '"Happiness is a state of consciousness."',
      '— "Connect with Kimberly Reid", 1/12/2011'
    );

    const result = stripQuotedTitlesFromAttributionLines(answer);

    expect(result).toContain("— Connect with Kimberly Reid, 1/12/2011");
    expect(result).not.toContain('— "Connect with Kimberly Reid"');
  });

  it("keeps quotation marks on a copied body span", () => {
    const answer = quotedAnswer(
      '"Happiness is a state of consciousness."',
      "— The Good Life with Jesse Dylan, 1/12/2011"
    );

    const result = stripQuotedTitlesFromAttributionLines(answer);

    expect(result).toBe(answer);
    expect(result).toContain('"Happiness is a state of consciousness."');
  });

  it("strips curly quotation marks from an attribution line", () => {
    const answer = quotedAnswer(
      "\u201cHappiness is a state of consciousness.\u201d",
      "— \u201cThe Good Life\u201d with Jesse Dylan, 1/12/2011"
    );

    const result = stripQuotedTitlesFromAttributionLines(answer);

    expect(result).toContain("\u201cHappiness is a state of consciousness.\u201d");
    expect(result).toContain("— The Good Life with Jesse Dylan, 1/12/2011");
    expect(result).not.toContain("\u201cThe Good Life\u201d");
  });

  it("strips quotation marks from a list-prefixed attribution line", () => {
    const result = stripQuotedTitlesFromAttributionLines('- — "The Good Life" with Jesse Dylan, 1/12/2011');

    expect(result).toBe("- — The Good Life with Jesse Dylan, 1/12/2011");
  });

  it("does not treat a markdown list of a quoted title as an attribution line", () => {
    expect(isQuoteAttributionLine('- "The Good Life"')).toBe(false);
    expect(stripQuotedTitlesFromAttributionLines('- "The Good Life"')).toBe('- "The Good Life"');
  });

  it("keeps quotation marks on a quoted question after an em dash", () => {
    const line = '— "Who are you?" he asked.';
    expect(stripQuotedTitlesFromAttributionLines(line)).toBe(line);
  });

  it("keeps quotation marks when the quote is not the work name", () => {
    const line = '— Swami, quoting Master: "Be happy."';
    expect(stripQuotedTitlesFromAttributionLines(line)).toBe(line);
  });
});
