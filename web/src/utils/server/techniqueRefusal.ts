/**
 * Detect Luca technique-refusal answers so follow-up chips are not generated.
 *
 * The helper matches the start of the streamed answer. It does not read
 * ananda-base.txt at runtime. Live template coverage lives in the unit test.
 *
 * A technique refusal starts with "I can't teach or explain". The first
 * sentence contains "practice details here." That covers the Kriya / Maha Mudra
 * templates and the other-technique templates after [technique name] is filled in.
 */
const TECHNIQUE_REFUSAL_PREFIX = "I can't teach or explain";
const TECHNIQUE_REFUSAL_FIRST_SENTENCE_MARKER = "practice details here.";

export function isTechniqueRefusal(fullResponse: string): boolean {
  if (typeof fullResponse !== "string" || fullResponse.length === 0) {
    return false;
  }

  const text = fullResponse.trimStart();
  if (!text.startsWith(TECHNIQUE_REFUSAL_PREFIX)) {
    return false;
  }

  const periodIndex = text.indexOf(".");
  const firstSentence = periodIndex === -1 ? text : text.slice(0, periodIndex + 1);
  return firstSentence.includes(TECHNIQUE_REFUSAL_FIRST_SENTENCE_MARKER);
}
