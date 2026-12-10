/** @jest-environment node */

import { hashQuestion, QUESTION_HASH_HEX_LENGTH } from "@/utils/server/questionHash";
import { extractVercelRequestId, resolveRequestId } from "@/utils/server/vercelRequestId";

describe("hashQuestion", () => {
  test("is stable for the same trimmed text", () => {
    const first = hashQuestion("  What is karma?  ");
    const second = hashQuestion("What is karma?");
    expect(first).toBe(second);
    expect(first).toHaveLength(QUESTION_HASH_HEX_LENGTH);
    expect(first).toMatch(/^[0-9a-f]{12}$/);
  });

  test("does not contain the question text", () => {
    const question = "What did Swami teach about willpower?";
    const hashed = hashQuestion(question);
    expect(hashed).not.toContain("willpower");
    expect(hashed.toLowerCase()).not.toContain("swami");
    expect(JSON.stringify({ questionHash: hashed })).not.toContain(question);
  });
});

describe("extractVercelRequestId", () => {
  test("uses the value after the last ::", () => {
    expect(extractVercelRequestId("sfo1::iad1::abc123")).toBe("abc123");
  });

  test("falls back when the header is missing", () => {
    expect(resolveRequestId(null, () => "generated-id")).toBe("generated-id");
  });

  test("returns null for a long request id", () => {
    expect(extractVercelRequestId(`sfo1::${"a".repeat(65)}`)).toBeNull();
  });

  test("returns null for a request id with spaces", () => {
    expect(extractVercelRequestId("sfo1::abc 123")).toBeNull();
  });

  test("returns null for a request id with quotes or line breaks", () => {
    expect(extractVercelRequestId('sfo1::abc"123')).toBeNull();
    expect(extractVercelRequestId("sfo1::abc\n123")).toBeNull();
  });
});
