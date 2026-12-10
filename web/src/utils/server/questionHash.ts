import { createHash } from "crypto";

/** First 12 hex chars of SHA-256 of the trimmed question. Never log the question text. */
export const QUESTION_HASH_HEX_LENGTH = 12;

export function hashQuestion(question: string): string {
  const trimmed = typeof question === "string" ? question.trim() : "";
  return createHash("sha256").update(trimmed, "utf8").digest("hex").slice(0, QUESTION_HASH_HEX_LENGTH);
}
