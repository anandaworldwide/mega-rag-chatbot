/**
 * @jest-environment node
 *
 * Attribution lines name a work. Quotation marks belong only on body text
 * copied from a retrieved source. Titles in attribution lines must not
 * keep quotation marks.
 */

import { finalizeRetrievalUserAnswer } from "../../../src/utils/server/tools/retrievalTools";

describe("quote attribution lines", () => {
  it("does not keep quotation marks on a show title in an attribution line", () => {
    const answer = [
      "# Quotes",
      '"Happiness is a state of consciousness."',
      '— "The Good Life" with Jesse Dylan, 1/12/2011',
    ].join("\n");

    const result = finalizeRetrievalUserAnswer({
      answerText: answer,
      afterRetrievalAttempt: true,
    });

    expect(result.usedFallback).toBe(false);
    expect(result.text).toContain('"Happiness is a state of consciousness."');
    expect(result.text).toContain("— The Good Life with Jesse Dylan, 1/12/2011");
    expect(result.text).not.toContain('— "The Good Life"');
  });
});
