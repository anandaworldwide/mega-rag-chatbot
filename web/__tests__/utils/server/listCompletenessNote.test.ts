/** @jest-environment node */

import fs from "fs";
import path from "path";
import {
  isExhaustiveListQuestion,
  isListCompletenessNoteEnabled,
  parseListCompletenessNote,
  renderListCompletenessNoteText,
  resolveListCompletenessNoteParagraph,
  warnListCompletenessNoteConfig,
  type ListCompletenessNoteInput,
} from "@/utils/server/listCompletenessNote";

const ENABLED_CONFIG = {
  enabled: true,
  catalogUrl: "https://catalog.example.com/books/",
  noteText: "This list can be incomplete. See the full catalog: [Books]({catalogUrl}).",
};

const RENDERED_NOTE =
  "This list can be incomplete. See the full catalog: [Books](https://catalog.example.com/books/).";

const THREE_ITEM_LIST = `- Autobiography of a Yogi
- The New Path
- The Essence of Self-Realization`;

const TWO_ITEM_LIST = `- Autobiography of a Yogi
- The New Path`;

const DECLINE_PROSE =
  "I cannot provide a complete catalog of every title. A few books come up often in these talks.";

function resolveNote(overrides: Partial<ListCompletenessNoteInput> = {}) {
  return resolveListCompletenessNoteParagraph({
    config: ENABLED_CONFIG,
    isListRequest: true,
    answer: THREE_ITEM_LIST,
    ...overrides,
  });
}

describe("isExhaustiveListQuestion", () => {
  it.each([
    "list all",
    "List all books.",
    "LIST ALL",
    "Please list all of his books!",
    "list every book",
    "List every title.",
    "all of Yogananda's books",
    "What are all of Swami Kriyananda's books?",
    "all of the master's books",
    "all the books by Swami",
    "every book",
    "every books",
    "Give me a complete list",
    "a full list of titles",
    "all titles",
    "list all?",
    "list all:",
  ])("matches %s", (question) => {
    expect(isExhaustiveListQuestion(question)).toBe(true);
  });

  it.each([
    "what is all this about",
    "is it all right",
    "all is well",
    "list some",
    "list some books",
    "top 3 books",
    "recommend a book",
    "tell me about the book Autobiography of a Yogi",
    "all beings",
    "love all",
    "what are some books by Yogananda",
    "list a few titles",
    "is all well with the books",
    "all right, tell me about meditation",
    "books for all ages",
    "give me a list of some books",
    "the list is all I need",
    "overall this book",
    "allow all",
    "all of this is about the book",
    "every booking at the center",
    "complete listing of talks",
  ])("does not match %s", (question) => {
    expect(isExhaustiveListQuestion(question)).toBe(false);
  });

  it("returns false for empty input", () => {
    expect(isExhaustiveListQuestion("")).toBe(false);
    expect(isExhaustiveListQuestion("   ")).toBe(false);
  });
});

describe("parseListCompletenessNote", () => {
  it("parses an enabled https object and trims fields", () => {
    expect(parseListCompletenessNote(ENABLED_CONFIG)).toEqual(ENABLED_CONFIG);
    expect(
      parseListCompletenessNote({
        enabled: "true",
        catalogUrl: "  https://catalog.example.com/books/  ",
        noteText: "  Note  ",
      })
    ).toEqual({
      enabled: false,
      catalogUrl: "https://catalog.example.com/books/",
      noteText: "Note",
    });
  });

  it("omits catalogUrl when the scheme is not https", () => {
    expect(
      parseListCompletenessNote({
        enabled: true,
        catalogUrl: "http://catalog.example.com/books/",
        noteText: ENABLED_CONFIG.noteText,
      })
    ).toEqual({ enabled: true, noteText: ENABLED_CONFIG.noteText });
    expect(
      parseListCompletenessNote({
        enabled: true,
        catalogUrl: "ftp://catalog.example.com/books/",
        noteText: ENABLED_CONFIG.noteText,
      })
    ).toEqual({ enabled: true, noteText: ENABLED_CONFIG.noteText });
    expect(
      isListCompletenessNoteEnabled(
        parseListCompletenessNote({
          enabled: true,
          catalogUrl: "http://catalog.example.com/books/",
          noteText: ENABLED_CONFIG.noteText,
        })
      )
    ).toBe(false);
  });

  it("returns undefined for missing or invalid values", () => {
    expect(parseListCompletenessNote(undefined)).toBeUndefined();
    expect(parseListCompletenessNote(null)).toBeUndefined();
    expect(parseListCompletenessNote("enabled")).toBeUndefined();
    expect(parseListCompletenessNote([])).toBeUndefined();
    expect(parseListCompletenessNote({})).toBeUndefined();
  });
});

describe("isListCompletenessNoteEnabled", () => {
  it("is on only from a complete site-config object", () => {
    expect(isListCompletenessNoteEnabled(ENABLED_CONFIG)).toBe(true);
    expect(isListCompletenessNoteEnabled(undefined)).toBe(false);
    expect(isListCompletenessNoteEnabled({})).toBe(false);
    expect(isListCompletenessNoteEnabled({ ...ENABLED_CONFIG, enabled: false })).toBe(false);
    process.env.LIST_COMPLETENESS_NOTE = "true";
    expect(isListCompletenessNoteEnabled(undefined)).toBe(false);
    delete process.env.LIST_COMPLETENESS_NOTE;
  });
});

describe("renderListCompletenessNoteText", () => {
  it("builds the markdown link from catalogUrl", () => {
    expect(renderListCompletenessNoteText(ENABLED_CONFIG)).toBe(RENDERED_NOTE);
    expect(
      renderListCompletenessNoteText({
        ...ENABLED_CONFIG,
        noteText: "This list can be incomplete. See the full catalog: [Books](https://catalog.example.com/books/).",
      })
    ).toBe(RENDERED_NOTE);
  });
});

describe("resolveListCompletenessNoteParagraph", () => {
  it("adds the note once for a 3-item list", () => {
    const first = resolveNote();
    expect(first).toBe(`\n\n${RENDERED_NOTE}`);
    expect(resolveNote({ answer: `${THREE_ITEM_LIST}${first}` })).toBeNull();
  });

  it("does not add the note for decline prose", () => {
    expect(resolveNote({ answer: DECLINE_PROSE })).toBeNull();
  });

  it("does not add the note for a 2-item answer", () => {
    expect(resolveNote({ answer: TWO_ITEM_LIST })).toBeNull();
  });

  it("does not add the note when config is off, the URL is present, the request is aborted, or the answer is empty", () => {
    expect(resolveNote({ config: { ...ENABLED_CONFIG, enabled: false } })).toBeNull();
    expect(resolveNote({ config: undefined })).toBeNull();
    expect(resolveNote({ isListRequest: false })).toBeNull();
    expect(resolveNote({ isAborted: true })).toBeNull();
    expect(resolveNote({ answerWasStreamed: false })).toBeNull();
    expect(resolveNote({ answer: "   " })).toBeNull();
    expect(resolveNote({ answer: `${THREE_ITEM_LIST}\nSee https://catalog.example.com/books/` })).toBeNull();
  });
});

describe("warnListCompletenessNoteConfig", () => {
  it("warns only when enabled is true and required fields are missing", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    warnListCompletenessNoteConfig("test-site", { enabled: true });
    warnListCompletenessNoteConfig("test-site", ENABLED_CONFIG);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("bundled site config", () => {
  it("enables listCompletenessNote only where config.json sets a complete https object", () => {
    const configPath = path.join(process.cwd(), "site-config", "config.json");
    const all = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<
      string,
      { listCompletenessNote?: { enabled?: boolean; catalogUrl?: string; noteText?: string } }
    >;
    let enabledCount = 0;
    for (const site of Object.values(all)) {
      const raw = parseListCompletenessNote(site.listCompletenessNote);
      if (isListCompletenessNoteEnabled(raw)) {
        enabledCount += 1;
        expect(raw?.catalogUrl?.startsWith("https://")).toBe(true);
        expect(raw?.noteText).toContain("This list can be incomplete. See the full catalog:");

      } else {
        expect(raw?.enabled === true).toBe(false);
      }
    }
    expect(enabledCount).toBeGreaterThanOrEqual(1);
  });
});
