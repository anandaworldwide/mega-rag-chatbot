/** @jest-environment node */

import { daysSince, hoursSince } from "@/utils/server/dateUtils";

describe("hoursSince", () => {
  const hourMs = 60 * 60 * 1000;
  const now = Date.UTC(2026, 6, 26, 12, 0, 0);

  it("returns fractional hours since a timestamp", () => {
    expect(hoursSince(new Date(now - 24 * hourMs), now)).toBe(24);
    expect(hoursSince(new Date(now - 12.5 * hourMs), now)).toBe(12.5);
  });

  it("returns 0 for missing or future timestamps", () => {
    expect(hoursSince(undefined, now)).toBe(0);
    expect(hoursSince(new Date(now + hourMs), now)).toBe(0);
  });
});

describe("daysSince", () => {
  const dayMs = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 6, 26, 12, 0, 0);

  it("returns whole days", () => {
    expect(daysSince(new Date(now - 3 * dayMs), now)).toBe(3);
  });
});
