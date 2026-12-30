/**
 * Optional post-answer note for exhaustive list questions.
 * All wording and the catalog URL come from site config. No env var.
 * Detection is a narrow English check on the user question only.
 * The resolver takes that result as a boolean so a later step can replace it.
 */

import type { ListCompletenessNoteConfig } from "@/types/siteConfig";

export type { ListCompletenessNoteConfig };

const EXHAUSTIVE_LIST_PATTERNS: RegExp[] = [
  /\blist all\b/,
  /\blist every\b/,
  /\ball of (?:[a-z0-9]+(?:\s+[a-z0-9]+){0,4})'s books\b/,
  /\ball the books by\b/,
  /\bevery books?\b/,
  /\bcomplete list\b/,
  /\bfull list\b/,
  /\ball titles\b/,
];

const MARKDOWN_LIST_ITEM = /^\s*(?:[-*]|\d+\.)\s+\S/;
const MIN_LIST_ITEMS_FOR_NOTE = 3;

export type ListCompletenessNoteInput = {
  config?: ListCompletenessNoteConfig | null;
  answer: string;
  isListRequest: boolean;
  isAborted?: boolean;
  answerWasStreamed?: boolean;
};

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isHttpsCatalogUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export function parseListCompletenessNote(raw: unknown): ListCompletenessNoteConfig | undefined {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const rawUrl = asTrimmedString(obj.catalogUrl);
  const catalogUrl = rawUrl && isHttpsCatalogUrl(rawUrl) ? rawUrl : "";
  const noteText = asTrimmedString(obj.noteText);
  const enabled = obj.enabled === true;
  if (!enabled && !catalogUrl && !noteText) {
    return undefined;
  }
  const parsed: ListCompletenessNoteConfig = { enabled };
  if (catalogUrl) {
    parsed.catalogUrl = catalogUrl;
  }
  if (noteText) {
    parsed.noteText = noteText;
  }
  return parsed;
}

export function isListCompletenessNoteEnabled(config?: ListCompletenessNoteConfig | null): boolean {
  return (
    config?.enabled === true &&
    asTrimmedString(config.catalogUrl) !== "" &&
    asTrimmedString(config.noteText) !== ""
  );
}

export function warnListCompletenessNoteConfig(siteId: string, config?: ListCompletenessNoteConfig | null): void {
  if (!config || config.enabled !== true) {
    return;
  }
  if (asTrimmedString(config.catalogUrl) && asTrimmedString(config.noteText)) {
    return;
  }
  console.warn(
    `[site-config] Site "${siteId}" has listCompletenessNote.enabled=true but catalogUrl or noteText is missing. The note stays off.`
  );
}

function normalizeListQuestion(question: string): string {
  return question
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isExhaustiveListQuestion(question: string): boolean {
  if (typeof question !== "string" || !question.trim()) {
    return false;
  }
  const normalized = normalizeListQuestion(question);
  if (!normalized) {
    return false;
  }
  return EXHAUSTIVE_LIST_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function renderListCompletenessNoteText(config: ListCompletenessNoteConfig): string | null {
  const catalogUrl = asTrimmedString(config.catalogUrl);
  const noteText = asTrimmedString(config.noteText);
  if (!catalogUrl || !noteText) {
    return null;
  }
  return noteText.replaceAll("{catalogUrl}", catalogUrl);
}

function answerContainsCatalogUrl(answer: string, catalogUrl: string): boolean {
  if (answer.includes(catalogUrl)) {
    return true;
  }
  const withoutSlash = catalogUrl.replace(/\/+$/, "");
  return withoutSlash.length > 0 && answer.includes(withoutSlash);
}

function countMarkdownListItems(answer: string): number {
  return answer.split(/\r?\n/).filter((line) => MARKDOWN_LIST_ITEM.test(line)).length;
}

/**
 * Returns a markdown paragraph suffix to append once, or null when the note
 * must not be added.
 */
export function resolveListCompletenessNoteParagraph(input: ListCompletenessNoteInput): string | null {
  if (input.isAborted === true || input.answerWasStreamed === false) {
    return null;
  }
  if (input.isListRequest !== true) {
    return null;
  }
  if (!isListCompletenessNoteEnabled(input.config)) {
    return null;
  }
  const answer = typeof input.answer === "string" ? input.answer : "";
  if (!answer.trim()) {
    return null;
  }
  if (countMarkdownListItems(answer) < MIN_LIST_ITEMS_FOR_NOTE) {
    return null;
  }
  const catalogUrl = asTrimmedString(input.config?.catalogUrl);
  if (answerContainsCatalogUrl(answer, catalogUrl)) {
    return null;
  }
  const note = renderListCompletenessNoteText(input.config as ListCompletenessNoteConfig);
  if (!note) {
    return null;
  }
  if (answer.includes(note)) {
    return null;
  }
  return `\n\n${note}`;
}
