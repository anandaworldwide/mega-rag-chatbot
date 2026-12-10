/** @jest-environment node */

import { canEmitModelOutput, CHAT_SECURITY_STEPS } from "@/utils/server/chatSecurityGate";

describe("chat security order", () => {
  test("model output is blocked until auth, rate limit, and access all pass", () => {
    expect(CHAT_SECURITY_STEPS).toEqual(["auth", "rateLimit", "access"]);
    expect(canEmitModelOutput([])).toBe(false);
    expect(canEmitModelOutput(["auth"])).toBe(false);
    expect(canEmitModelOutput(["auth", "rateLimit"])).toBe(false);
    expect(canEmitModelOutput(["auth", "rateLimit", "access"])).toBe(true);
  });

  test("a failed check cannot emit model output", () => {
    expect(canEmitModelOutput(["auth", "access"])).toBe(false);
    expect(canEmitModelOutput(["rateLimit", "access"])).toBe(false);
  });
});
