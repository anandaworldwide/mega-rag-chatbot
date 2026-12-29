import { getCurrentCalendarYear, replaceYearPlaceholder } from "@/utils/replaceYearPlaceholder";

describe("replaceYearPlaceholder", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-06-15T12:00:00Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("replaces {year} with the current calendar year", () => {
    expect(replaceYearPlaceholder("Copyright © {year} Example")).toBe("Copyright © 2026 Example");
  });

  it("replaces every {year} token in a label", () => {
    expect(replaceYearPlaceholder("{year}–{year}")).toBe("2026–2026");
  });

  it("leaves labels without {year} unchanged", () => {
    expect(replaceYearPlaceholder("Contact")).toBe("Contact");
  });

  it("uses an explicit year when provided", () => {
    expect(replaceYearPlaceholder("© {year}", 2031)).toBe("© 2031");
  });

  it("reads the calendar year from the system time", () => {
    expect(getCurrentCalendarYear()).toBe(2026);
  });
});
