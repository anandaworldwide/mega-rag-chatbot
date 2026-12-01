/**
 * Attribution lines name a work. Quotation marks belong only on body text
 * copied from a retrieved source. Strip quotation marks from work names on
 * those lines. Do not use language word lists.
 */

const DOUBLE_QUOTE_MARKS = /[\u201c\u201d\u201e\u201f\u00ab\u00bb"]/g;
const MARKDOWN_LINE_PREFIX = /^(?:\s*>\s*)*(?:(?:[-*+]|\d+[.)])\s+)*/;

function lineBodyAfterMarkdownPrefix(line: string): string {
  return line.replace(MARKDOWN_LINE_PREFIX, "").trimStart();
}

/** True when the line is an em-dash or en-dash attribution line. */
export function isQuoteAttributionLine(line: string): boolean {
  return /^[—–]/.test(lineBodyAfterMarkdownPrefix(line));
}

/**
 * Remove quotation marks from attribution lines only.
 * Copied body spans on other lines keep their quotation marks.
 */
export function stripQuotedTitlesFromAttributionLines(text: string): string {
  if (!text) {
    return text;
  }

  return text
    .split("\n")
    .map((line) => {
      if (!isQuoteAttributionLine(line)) {
        return line;
      }
      return line.replace(DOUBLE_QUOTE_MARKS, "");
    })
    .join("\n");
}
