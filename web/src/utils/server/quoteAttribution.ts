/**
 * Attribution lines name a work. Quotation marks belong only on body text
 * copied from a retrieved source. Strip quotation marks from the work name
 * on those lines. Do not use language word lists.
 */

const MARKDOWN_LINE_PREFIX = /^(?:\s*>\s*)*(?:(?:[-*+]|\d+[.)])\s+)*/;
const WORK_NAME_TAIL = /^(?:$|,|\s*with\b)/;
const SENTENCE_END_IN_QUOTE = /[.?!]$/;

const QUOTE_CLOSERS: Record<string, string> = {
  '"': '"',
  "\u201c": "\u201d",
  "\u201e": "\u201d",
  "\u00ab": "\u00bb",
};

function lineBodyAfterMarkdownPrefix(line: string): string {
  return line.replace(MARKDOWN_LINE_PREFIX, "").trimStart();
}

/** True when the line is an em-dash or en-dash attribution line. */
export function isQuoteAttributionLine(line: string): boolean {
  return /^[—–]/.test(lineBodyAfterMarkdownPrefix(line));
}

type QuotedWorkName = {
  inner: string;
  rest: string;
};

function quotedWorkNameAfterDash(afterDash: string): QuotedWorkName | null {
  if (!afterDash) {
    return null;
  }
  const closer = QUOTE_CLOSERS[afterDash[0]];
  if (!closer) {
    return null;
  }
  const end = afterDash.indexOf(closer, 1);
  if (end === -1) {
    return null;
  }
  return {
    inner: afterDash.slice(1, end),
    rest: afterDash.slice(end + 1),
  };
}

function stripWorkNameQuotesOnAttributionLine(line: string): string {
  const prefixMatch = line.match(MARKDOWN_LINE_PREFIX);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const restOfLine = line.slice(prefix.length);
  const dashMatch = restOfLine.match(/^(\s*)([—–]\s*)/);
  if (!dashMatch) {
    return line;
  }
  const quoted = quotedWorkNameAfterDash(restOfLine.slice(dashMatch[0].length));
  if (!quoted) {
    return line;
  }
  if (SENTENCE_END_IN_QUOTE.test(quoted.inner.trim())) {
    return line;
  }
  if (!WORK_NAME_TAIL.test(quoted.rest.trimStart())) {
    return line;
  }
  return `${prefix}${dashMatch[1]}${dashMatch[2]}${quoted.inner}${quoted.rest}`;
}

/**
 * Remove quotation marks from the work name on an attribution line.
 * The work name is the quoted segment right after the dash, before "with",
 * a comma, or the end of the line. Copied body spans keep their marks.
 */
export function stripQuotedTitlesFromAttributionLines(text: string): string {
  if (!text) {
    return text;
  }

  return text.split("\n").map(stripWorkNameQuotesOnAttributionLine).join("\n");
}

/**
 * True when more characters on this dash line cannot change quote-title cleanup.
 * isQuoteAttributionLine has no length bound. This is the real release bound.
 */
export function attributionLineCleanupSettled(line: string): boolean {
  const prefixMatch = line.match(MARKDOWN_LINE_PREFIX);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const restOfLine = line.slice(prefix.length);
  const dashMatch = restOfLine.match(/^(\s*)([—–]\s*)/);
  if (!dashMatch) {
    return Boolean(restOfLine.trim());
  }
  const after = restOfLine.slice(dashMatch[0].length);
  if (!after) {
    return false;
  }
  const closer = QUOTE_CLOSERS[after[0]];
  if (!closer) {
    return true;
  }
  const end = after.indexOf(closer, 1);
  if (end === -1) {
    return false;
  }
  const rest = after.slice(end + 1);
  const trimmed = rest.trimStart();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith(",") || /^with\b/i.test(trimmed)) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if ("with".startsWith(lower) && lower.length < 4) {
    return false;
  }
  return true;
}
