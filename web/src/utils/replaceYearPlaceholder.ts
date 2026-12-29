/** Token in footer link labels. Render replaces it with the current calendar year. */
export const YEAR_PLACEHOLDER = "{year}";

/** Calendar year from a Date. Server and client call this the same way. */
export function getCurrentCalendarYear(now: Date = new Date()): number {
  return now.getFullYear();
}

/**
 * Replace every `{year}` token in a label with a calendar year.
 * Labels without the token stay unchanged.
 */
export function replaceYearPlaceholder(label: string, year: number = getCurrentCalendarYear()): string {
  return label.split(YEAR_PLACEHOLDER).join(String(year));
}
