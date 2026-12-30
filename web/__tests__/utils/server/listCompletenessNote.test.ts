/** @jest-environment node */

import fs from "fs";
import path from "path";
import {
  EXHAUSTIVE_LIST_PATTERN_IDS,
  isExhaustiveListQuestion,
  isListCompletenessNoteEnabled,
  parseListCompletenessNote,
  renderListCompletenessNoteText,
  resolveListCompletenessNoteParagraph,
  warnListCompletenessNoteConfig,
} from "@/utils/server/listCompletenessNote";

const ENABLED_CONFIG = {
  enabled: true,
  catalogUrl: "https://catalog.example.com/books/",
  noteText: "This list may not be complete. See the full catalog: [Books]({catalogUrl}).",
};

const RENDERED_NOTE =
  "This list may not be complete. See the full catalog: [Books](https://catalog.example.com/books/).";

describe("isExhaustiveListQuestion", () => {
  it("exposes the English match forms", () => {
    expect(EXHAUSTIVE_LIST_PATTERN_IDS).toEqual([
      "list all",
      "list every",
      "all of X's books",
      "all the books by",
      "every book",
      "complete list",
      "full list",
      "all titles",
    ]);
  });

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
  it("parses an enabled object", () => {
    expect(parseListCompletenessNote(ENABLED_CONFIG)).toEqual(ENABLED_CONFIG);
  });

  it("trims fields and treats enabled as a strict boolean", () => {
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

  it("returns undefined for missing or invalid values", () => {
    expect(parseListCompletenessNote(undefined)).toBeUndefined();
    expect(parseListCompletenessNote(null)).toBeUndefined();
    expect(parseListCompletenessNote("enabled")).toBeUndefined();
    expect(parseListCompletenessNote([])).toBeUndefined();
    expect(parseListCompletenessNote({})).toBeUndefined();
  });
});

describe("isListCompletenessNoteEnabled", () => {
  const originalEnv = process.env.LIST_COMPLETENESS_NOTE;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.LIST_COMPLETENESS_NOTE;
    } else {
      process.env.LIST_COMPLETENESS_NOTE = originalEnv;
    }
  });

  it("is off when config is omitted or incomplete", () => {
    expect(isListCompletenessNoteEnabled(undefined)).toBe(false);
    expect(isListCompletenessNoteEnabled({})).toBe(false);
    expect(isListCompletenessNoteEnabled({ ...ENABLED_CONFIG, enabled: false })).toBe(false);
    expect(isListCompletenessNoteEnabled({ enabled: true, catalogUrl: ENABLED_CONFIG.catalogUrl })).toBe(
      false
    );
    expect(isListCompletenessNoteEnabled({ enabled: true, noteText: ENABLED_CONFIG.noteText })).toBe(false);
  });

  it("is on only from site config", () => {
    expect(isListCompletenessNoteEnabled(ENABLED_CONFIG)).toBe(true);
  });

  it("does not turn on from an environment variable", () => {
    process.env.LIST_COMPLETENESS_NOTE = "true";
    expect(isListCompletenessNoteEnabled({})).toBe(false);
    expect(isListCompletenessNoteEnabled(undefined)).toBe(false);
  });
});

describe("renderListCompletenessNoteText", () => {
  it("builds the markdown link from catalogUrl", () => {
    expect(renderListCompletenessNoteText(ENABLED_CONFIG)).toBe(RENDERED_NOTE);
  });
});

describe("resolveListCompletenessNoteParagraph", () => {
  const question = "List all of Yogananda's books";
  const answer = "Here are several titles from the library.";

  it("appends the note once as a final markdown paragraph", () => {
    const first = resolveListCompletenessNoteParagraph({
      config: ENABLED_CONFIG,
      question,
      answer,
    });
    expect(first).toBe(`\n\n${RENDERED_NOTE}`);
    const second = resolveListCompletenessNoteParagraph({
      config: ENABLED_CONFIG,
      question,
      answer: `${answer}${first}`,
    });
    expect(second).toBeNull();
  });

  it("does not add the note when config is off", () => {
    expect(
      resolveListCompletenessNoteParagraph({
        config: { ...ENABLED_CONFIG, enabled: false },
        question,
        answer,
      })
    ).toBeNull();
    expect(
      resolveListCompletenessNoteParagraph({
        config: undefined,
        question,
        answer,
      })
    ).toBeNull();
  });

  it("does not add the note when the answer already has the catalog URL", () => {
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question,
        answer: `See https://catalog.example.com/books/ for more.`,
      })
    ).toBeNull();
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question,
        answer: `See https://catalog.example.com/books without a slash.`,
      })
    ).toBeNull();
  });

  it("does not add the note for empty, error, refusal, or unstreamed answers", () => {
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question,
        answer: "   ",
      })
    ).toBeNull();
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question,
        answer,
        isError: true,
      })
    ).toBeNull();
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question,
        answer,
        isRefusal: true,
      })
    ).toBeNull();
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question,
        answer,
        answerWasStreamed: false,
      })
    ).toBeNull();
  });

  it("does not add the note for a normal question", () => {
    expect(
      resolveListCompletenessNoteParagraph({
        config: ENABLED_CONFIG,
        question: "What is meditation?",
        answer,
      })
    ).toBeNull();
  });
});

describe("warnListCompletenessNoteConfig", () => {
  it("warns when enabled is true but required fields are missing", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    warnListCompletenessNoteConfig("test-site", { enabled: true });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("does not warn for a complete enabled object", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    warnListCompletenessNoteConfig("test-site", ENABLED_CONFIG);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("bundled site config", () => {
  it("enables listCompletenessNote only where config.json sets the object", () => {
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
        expect(raw?.catalogUrl).toBe("https://www.ananda.org/books/");
        expect(raw?.noteText).toContain("{catalogUrl}");
      } else {
        expect(raw?.enabled === true).toBe(false);
      }
    }
    expect(enabledCount).toBeGreaterThanOrEqual(1);
  });
});
