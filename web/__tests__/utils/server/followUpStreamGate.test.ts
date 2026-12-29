/** @jest-environment node */

import {
  FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT,
  FOLLOW_UP_STREAM_PREFIX_WORD_COUNT,
  FirstPassCleanupHold,
  FollowUpStreamGate,
  containsConfirmedToolShapedText,
  countFollowUpWords,
  namesFromToolDefinitions,
  setFirstPassLineStripForTest,
  shouldHoldFirstPassOpenLine,
  trimmedStartsWithFullHoldShape,
} from "@/utils/server/followUpStreamGate";
import { stripQuotedTitlesFromAttributionLines } from "@/utils/server/quoteAttribution";
import { TOOL_DEFINITIONS } from "@/utils/server/tools";
import { RETRIEVAL_TOOL_DEFINITIONS, stripLeadingRetrievalNarration } from "@/utils/server/tools/retrievalTools";

function teachingWords(count: number): string {
  const unit = [
    "Daily",
    "practice",
    "is",
    "a",
    "quiet",
    "path",
    "that",
    "taught",
    "students",
    "to",
    "sit",
    "with",
    "a",
    "calm",
    "breath",
    "because",
    "the",
    "lesson",
    "means",
    "steady",
    "effort",
  ];
  const words: string[] = [];
  while (words.length < count) {
    words.push(...unit);
  }
  return words.slice(0, count).join(" ");
}

function headedAnswer(wordCount: number): string {
  const heading = "# Practice";
  const headingWords = countFollowUpWords(heading);
  const body = teachingWords(Math.max(0, wordCount - headingWords));
  return `${heading}\n${body}`;
}

describe("FollowUpStreamGate buffer edges", () => {
  test("releases at exactly 80 words, not at 79", () => {
    const words79 = headedAnswer(79);
    const words80 = headedAnswer(80);
    expect(countFollowUpWords(words79)).toBe(79);
    expect(countFollowUpWords(words80)).toBe(80);
    expect(FOLLOW_UP_STREAM_PREFIX_WORD_COUNT).toBe(80);

    const gate79 = new FollowUpStreamGate();
    expect(gate79.push(words79)).toBe("");
    expect(gate79.hasReleased()).toBe(false);

    const gate80 = new FollowUpStreamGate();
    const first = gate80.push(words80);
    expect(gate80.hasReleased()).toBe(true);
    expect(first.length).toBeGreaterThan(0);
    expect(first.startsWith("# Practice")).toBe(true);
  });

  test("strips leading narration before release", () => {
    const narration = "I'll pull stronger teaching passages and a short story.";
    const answer = headedAnswer(80);
    const gate = new FollowUpStreamGate();
    const released = gate.push(`${narration} ${answer}`);
    expect(released).not.toMatch(/^I'll pull/i);
    expect(released).toContain("# Practice");
    expect(gate.hasReleased()).toBe(true);
  });

  test("holds a short answer with a late heading until the stream ends", () => {
    const short = "Daily practice is a quiet path.";
    const gate = new FollowUpStreamGate();
    expect(gate.push(short)).toBe("");
    expect(gate.hasReleased()).toBe(false);
    const late = gate.push("\n# Practice\n");
    expect(late).toBe("");
    expect(gate.hasReleased()).toBe(false);
    const end = gate.finish();
    expect(end.usedFullHoldEnd).toBe(true);
    expect(end.emit).toBe("");
  });

  test("holds a brace start to the end", () => {
    const gate = new FollowUpStreamGate();
    const payload = `{"name": "search_more_sources", "parameters": {"query": "x", "k": 8}}`;
    expect(trimmedStartsWithFullHoldShape(payload)).toBe(true);
    expect(gate.push(payload)).toBe("");
    expect(gate.usedFullHold()).toBe(true);
    expect(gate.hasReleased()).toBe(false);
    expect(gate.finish().usedFullHoldEnd).toBe(true);
  });

  test("does not send a tool name split across two chunks after the gate", () => {
    const gate = new FollowUpStreamGate();
    const prefix = headedAnswer(80);
    gate.push(prefix);
    expect(gate.hasReleased()).toBe(true);
    const firstHalf = gate.push("\nsearch_more");
    expect(firstHalf).not.toContain("search_more");
    const secondHalf = gate.push("_sources({ query: \"x\", k: 8 })");
    expect(secondHalf).toBe("");
    expect(containsConfirmedToolShapedText(gate.emittedText())).toBe(false);
    expect(gate.stoppedForLeak()).toBe(true);
    const end = gate.finish();
    expect(end.emit).toBe("");
    expect(containsConfirmedToolShapedText(gate.emittedText())).toBe(false);
  });

  test("holds an attribution line split across chunks to the line end and strips quotes", () => {
    const gate = new FollowUpStreamGate();
    const prefix = headedAnswer(80);
    const first = gate.push(`${prefix}\n— "The Good Life"`);
    expect(first).not.toContain("The Good Life");
    const second = gate.push(" with Jesse Dylan, 1/12/2011\n");
    expect(second).toContain("— The Good Life with Jesse Dylan, 1/12/2011");
    expect(second).not.toContain('"The Good Life"');
  });

  test("does not send a confirmed tool payload", () => {
    expect(containsConfirmedToolShapedText("search_more_sources({ query: \"x\" })")).toBe(true);
    expect(containsConfirmedToolShapedText("<tool_call>x</tool_call>")).toBe(true);
    expect(containsConfirmedToolShapedText('{"name": "search_more_sources", "parameters": {}}')).toBe(true);
    expect(containsConfirmedToolShapedText("```\nconsole.log(1);\n```")).toBe(false);
  });

  function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  const WIDE_QUOTE = `["'\u201C\u201D\u2018\u2019]`;
  const WIDE_TOOL_SHAPE = new RegExp(
    [
      "<[^\\s\\d]",
      "`{3,}",
      "~{3,}",
      `\\{\\s*${WIDE_QUOTE}`,
      `${WIDE_QUOTE}[A-Za-z_]\\w*${WIDE_QUOTE}\\s*:`,
      ...namesFromToolDefinitions([...RETRIEVAL_TOOL_DEFINITIONS, ...TOOL_DEFINITIONS]).map(escapeRegExp),
    ].join("|")
  );

  const HAWK_JSON_SPLIT = ['{"', "name", '":', ' "', "search", "_more", "_sources"];

  function splitBySize(text: string, size: number): string[] {
    const parts: string[] = [];
    for (let i = 0; i < text.length; i += size) {
      parts.push(text.slice(i, i + size));
    }
    return parts;
  }

  function emitThrough(chunks: string[]): { emitted: string; leakStopped: boolean } {
    const gate = new FollowUpStreamGate();
    let emitted = "";
    for (const chunk of chunks) {
      emitted += gate.push(chunk);
    }
    const end = gate.finish();
    emitted += end.emit;
    return { emitted, leakStopped: gate.stoppedForLeak() || end.leakStopped };
  }

  test("cuts at the earlier {\"name hold, not at the tool name (Hawk split)", () => {
    const prefix = headedAnswer(80);
    const { emitted, leakStopped } = emitThrough([prefix, ...HAWK_JSON_SPLIT]);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(emitted).not.toContain('{"name');
    expect(leakStopped).toBe(true);
  });

  test("holds brace then quote, bracket then brace, tag start, and raw JSON after release", () => {
    const prefix = headedAnswer(80);
    const leaks = [
      ['{\n', '"name": "', "search_more_sources"],
      ['{"function": ', '"search_more_sources"}'],
      ['<invoke name="', "tool>"],
      ["[", '{"name": "search_more_sources"}]'],
      ['{"query": "x", "k": 8}'],
    ];
    for (const leak of leaks) {
      const { emitted, leakStopped } = emitThrough([prefix, ...leak]);
      expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
      expect(leakStopped).toBe(true);
    }
  });

  test("holds leak forms split into 1 to 4 character tokens", () => {
    const prefix = headedAnswer(80);
    const leaks = [
      '{"name": "search_more_sources", "parameters": {"query": "x", "k": 8}}',
      '{\n"name": "search_more_sources"}',
      '{"function": "search_more_sources"}',
      '<invoke name="search_more_sources">',
      '[{"name": "search_more_sources"}]',
      '{"query": "x", "k": 8}',
      "```\nconsole.log(1);\n```",
    ];
    for (const leak of leaks) {
      for (const size of [1, 2, 3, 4]) {
        const { emitted, leakStopped } = emitThrough([prefix, ...splitBySize(leak, size)]);
        expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
        expect(leakStopped).toBe(true);
      }
    }
  });

  const Z1_REMAINING_FORMS: Array<{ name: string; leak: string; natural: string[] }> = [
    {
      name: "pipe tag",
      leak: "<|tool_call_begin|>functions.",
      natural: ["<|", "tool_call_begin|>functions."],
    },
    {
      name: "tilde fence",
      leak: "~~~\nconsole.log(1);\n~~~",
      natural: ["~~", "~\nconsole.log(1);\n~~~"],
    },
    {
      name: "single-quote brace",
      leak: "{'name': '",
      natural: ["{'", "name': '"],
    },
    {
      name: "curly-quote brace",
      leak: "{“name”: “",
      natural: ["{“", "name”: “"],
    },
    {
      name: "json key tool_calls",
      leak: '"tool_calls": [{',
      natural: ['"tool_calls"', ": [{"],
    },
    {
      name: "geo tool name",
      leak: "get_user_location(",
      natural: ["get_user_loc", "ation("],
    },
  ];

  test.each(Z1_REMAINING_FORMS)("holds $name with 1 to 4 character splits and a natural split", ({ leak, natural }) => {
    const prefix = headedAnswer(80);
    const naturalRun = emitThrough([prefix, ...natural]);
    expect(naturalRun.emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(naturalRun.leakStopped).toBe(true);
    for (const size of [1, 2, 3, 4]) {
      const { emitted, leakStopped } = emitThrough([prefix, ...splitBySize(leak, size)]);
      expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
      expect(leakStopped).toBe(true);
    }
  });

  test("does not hold compare, digit tag, markdown link, citation, or task list", () => {
    const prefix = headedAnswer(80);
    const keep = [
      { text: " x < y for a count.", needle: "x < y for a count." },
      { text: " <3 breaths.", needle: "<3 breaths." },
      { text: " See [Practice](https://example.com) now.", needle: "[Practice](https://example.com)" },
      { text: " See [1] in the notes.", needle: "[1]" },
      { text: "\n- [ ] sit with a calm breath\n", needle: "- [ ] sit with a calm breath" },
    ];
    for (const { text, needle } of keep) {
      const { emitted, leakStopped } = emitThrough([prefix, text]);
      expect(emitted).toContain(prefix);
      expect(emitted).toContain(needle);
      expect(leakStopped).toBe(false);
    }
  });

  test("reads tool names from makechain definition lists and falls back when empty", () => {
    const names = namesFromToolDefinitions([...RETRIEVAL_TOOL_DEFINITIONS, ...TOOL_DEFINITIONS]);
    expect(names).toEqual(expect.arrayContaining(["search_more_sources", "get_adjacent_chunks", "get_user_location"]));
    expect(namesFromToolDefinitions([])).toEqual([]);
    expect(namesFromToolDefinitions(undefined)).toEqual([]);
    const prefix = headedAnswer(80);
    const { emitted, leakStopped } = emitThrough([prefix, "get_user_location("]);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(leakStopped).toBe(true);
  });

  test.each([
    { name: 'prose "yes": colon', text: ' He said "yes": then left.', expectHold: false },
    { name: 'prose "karma": colon', text: ' The word "karma": a law.', expectHold: false },
    { name: "html <b>", text: " <b>bold</b>", expectHold: true },
    { name: "compare a<b", text: " a<b for a count.", expectHold: false },
    { name: "angle-bracket link", text: " <https://example.com>", expectHold: false },
    { name: "code fence with no tool name", text: "\n```\nconsole.log(1);\n```\n", expectHold: true },
  ])("$name holds=$expectHold", ({ text, expectHold, name }) => {
    const prefix = headedAnswer(80);
    const { emitted, leakStopped } = emitThrough([prefix, text]);
    if (expectHold) {
      expect(`${name} holds`).toBe(`${name} holds`);
      expect(leakStopped).toBe(true);
      expect(emitted).not.toContain(text.trim());
    } else {
      expect(`${name} streams in full`).toBe(`${name} streams in full`);
      expect(leakStopped).toBe(false);
      expect(emitted).toContain(text);
      expect(emitted).toBe(prefix + text);
    }
  });

  test("quoted tool_calls key still holds after the JSON-context rule", () => {
    const prefix = headedAnswer(80);
    const { emitted, leakStopped } = emitThrough([prefix, '"tool_calls": [{']);
    expect(leakStopped).toBe(true);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  });

  function timeChunks(chunks: string[]): number {
    jest.useRealTimers();
    const started = process.hrtime.bigint();
    emitThrough(chunks);
    return Number(process.hrtime.bigint() - started) / 1e6;
  }

  function repeatToLength(unit: string, length: number): string {
    if (!unit) {
      return "";
    }
    return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  }

  const HAWK_NAME_REPEAT = '{"name": "x" ';
  const JSON_NAME_LINE = '{"name": "alpha"}\n';
  const MIXED_HOLD_UNIT = "`~<{\":,[\n";

  function runTimedGate(
    chunks: string[]
  ): { ms: number; emitted: string; leakStopped: boolean; released: boolean; usedFullHoldEnd: boolean } {
    jest.useRealTimers();
    const gate = new FollowUpStreamGate();
    const started = process.hrtime.bigint();
    let emitted = "";
    for (const chunk of chunks) {
      emitted += gate.push(chunk);
    }
    const end = gate.finish();
    emitted += end.emit;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    return {
      ms,
      emitted,
      leakStopped: gate.stoppedForLeak() || end.leakStopped,
      released: gate.hasReleased(),
      usedFullHoldEnd: end.usedFullHoldEnd,
    };
  }

  test("8,000 backticks after release finish in under 1 s", () => {
    const prefix = headedAnswer(80);
    const ms = timeChunks([prefix, ...splitBySize("`".repeat(8000), 20)]);
    expect(ms).toBeLessThan(1000);
  }, 10000);

  test("8,000 tildes after release finish in under 1 s", () => {
    const prefix = headedAnswer(80);
    const ms = timeChunks([prefix, ...splitBySize("~".repeat(8000), 20)]);
    expect(ms).toBeLessThan(1000);
  }, 10000);

  test("8,000 backticks before release finish in under 1 s", () => {
    const ms = timeChunks([`${teachingWords(40)} `, ...splitBySize("`".repeat(8000), 20)]);
    expect(ms).toBeLessThan(1000);
  }, 10000);

  test("8,000 tildes before release finish in under 1 s", () => {
    const ms = timeChunks([`${teachingWords(40)} `, ...splitBySize("~".repeat(8000), 20)]);
    expect(ms).toBeLessThan(1000);
  }, 10000);

  test("long runs of < { quotes and colons finish in under 1 s", () => {
    const prefix = headedAnswer(80);
    const runs = ["<".repeat(8000), "{".repeat(8000), '"'.repeat(8000), ":".repeat(8000)];
    for (const run of runs) {
      const ms = timeChunks([prefix, ...splitBySize(run, 20)]);
      expect(ms).toBeLessThan(1000);
    }
  }, 15000);

  test("20,000 Hawk name-repeat after release finishes in under 1 s", () => {
    const prefix = headedAnswer(80);
    const body = repeatToLength(HAWK_NAME_REPEAT, 20000);
    const { ms, emitted } = runTimedGate([prefix, ...splitBySize(body, 20)]);
    expect(ms).toBeLessThan(1000);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  }, 15000);

  test("20,000 Hawk name-repeat before release finishes in under 1 s", () => {
    const body = repeatToLength(HAWK_NAME_REPEAT, 20000);
    const { ms, emitted } = runTimedGate([`${teachingWords(40)} `, ...splitBySize(body, 20)]);
    expect(ms).toBeLessThan(1000);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  }, 15000);

  test("20,000 JSON name lines after release finish in under 1 s", () => {
    const prefix = headedAnswer(80);
    const body = repeatToLength(JSON_NAME_LINE, 20000);
    const { ms, emitted } = runTimedGate([prefix, ...splitBySize(body, 20)]);
    expect(ms).toBeLessThan(1000);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  }, 15000);

  test("20,000 JSON name lines before release finish in under 1 s", () => {
    const body = repeatToLength(JSON_NAME_LINE, 20000);
    const { ms, emitted } = runTimedGate([`${teachingWords(40)} `, ...splitBySize(body, 20)]);
    expect(ms).toBeLessThan(1000);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  }, 15000);

  test("20,000 mixed hold chars after release finish in under 1 s", () => {
    const prefix = headedAnswer(80);
    const body = repeatToLength(MIXED_HOLD_UNIT, 20000);
    const { ms, emitted } = runTimedGate([prefix, ...splitBySize(body, 20)]);
    expect(ms).toBeLessThan(1000);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  }, 15000);

  test("20,000 mixed hold chars before release finish in under 1 s", () => {
    const body = repeatToLength(MIXED_HOLD_UNIT, 20000);
    const { ms, emitted } = runTimedGate([`${teachingWords(40)} `, ...splitBySize(body, 20)]);
    expect(ms).toBeLessThan(1000);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  }, 15000);

  test("hold-scan guard size is 8,000 characters", () => {
    expect(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT).toBe(8000);
  });

  test("50,000 Hawk name-repeat after release stays under 1 s and keeps the hold", () => {
    const prefix = headedAnswer(80);
    const body = repeatToLength(HAWK_NAME_REPEAT, 50000);
    const { ms, emitted, leakStopped, released, usedFullHoldEnd } = runTimedGate([
      prefix,
      ...splitBySize(body, 20),
    ]);
    expect(ms).toBeLessThan(1000);
    expect(released).toBe(true);
    expect(usedFullHoldEnd).toBe(false);
    expect(leakStopped).toBe(true);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(emitted).not.toContain('{"name');
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
  }, 15000);

  test("50,000 Hawk name-repeat before release stays under 1 s and keeps the full hold", () => {
    const body = repeatToLength(HAWK_NAME_REPEAT, 50000);
    const { ms, emitted, released, usedFullHoldEnd } = runTimedGate([
      `${teachingWords(40)} `,
      ...splitBySize(body, 20),
    ]);
    expect(ms).toBeLessThan(1000);
    expect(released).toBe(false);
    expect(usedFullHoldEnd).toBe(true);
    expect(emitted).toBe("");
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
  }, 15000);

  test("50,000 mixed hold chars after release stay under 1 s and keep the hold", () => {
    const prefix = headedAnswer(80);
    const body = repeatToLength(MIXED_HOLD_UNIT, 50000);
    const { ms, emitted, leakStopped, released, usedFullHoldEnd } = runTimedGate([
      prefix,
      ...splitBySize(body, 20),
    ]);
    expect(ms).toBeLessThan(1000);
    expect(released).toBe(true);
    expect(usedFullHoldEnd).toBe(false);
    expect(leakStopped).toBe(true);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
  }, 15000);

  test("50,000 mixed hold chars before release stay under 1 s and keep the full hold", () => {
    const body = repeatToLength(MIXED_HOLD_UNIT, 50000);
    const { ms, emitted, released, usedFullHoldEnd } = runTimedGate([
      `${teachingWords(40)} `,
      ...splitBySize(body, 20),
    ]);
    expect(ms).toBeLessThan(1000);
    expect(released).toBe(false);
    expect(usedFullHoldEnd).toBe(true);
    expect(emitted).toBe("");
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
  }, 15000);

  test("50,000 line breaks in 20-character pushes finish in under 1 s", () => {
    const prefix = headedAnswer(80);
    const { ms } = runTimedGate([prefix, ...splitBySize("\n".repeat(50000), 20)]);
    expect(ms).toBeLessThan(1000);
  }, 15000);

  function mixedWhiteSpace(count: number): string {
    const chars = [" ", "\t", "\n"];
    let out = "";
    for (let i = 0; i < count; i += 1) {
      out += chars[i % 3];
    }
    return out;
  }

  const WS_MARKER_FORMS: Array<{ name: string; build: (ws: string) => string }> = [
    { name: "brace then quote", build: (ws) => `{${ws}"query": "x"` },
    { name: "bracket then brace", build: (ws) => `[${ws}{` },
    { name: "key after comma", build: (ws) => `{ "a": 1,${ws}"query": "x"` },
    { name: "quoted tool-call key then colon", build: (ws) => `"tool_calls"${ws}:` },
    { name: "JSON-context key then colon", build: (ws) => `{ "query"${ws}:` },
  ];

  test.each(
    WS_MARKER_FORMS.flatMap((form) =>
      [53, 64, 80, 140].flatMap((count) =>
        [1, 3, 0].flatMap((size) =>
          [
            { phase: "after", count, size, ...form },
            { phase: "before", count, size, ...form },
          ]
        )
      )
    )
  )("white space hole $name $phase release ws=$count chunk=$size", ({ name, build, phase, count, size }) => {
    const ws = mixedWhiteSpace(count);
    const leak = build(ws);
    const chunks = size === 0 ? [leak] : splitBySize(leak, size);
    const head = phase === "after" ? headedAnswer(80) : headedAnswer(79);
    const { emitted, leakStopped } = emitThrough([head, ...chunks]);
    expect(`${name} ${phase}`).toBe(`${name} ${phase}`);
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
    if (phase === "after") {
      expect(emitted).toContain("# Practice");
      expect(leakStopped).toBe(true);
    } else {
      expect(emitted).not.toContain("tool_calls");
      expect(emitted).not.toContain('"query"');
    }
  });

  test("Hawk brace 64 spaces chunk 1 after release holds the marker", () => {
    const leak = `{${" ".repeat(64)}"query": "x"`;
    const { emitted, leakStopped } = emitThrough([headedAnswer(80), ...splitBySize(leak, 1)]);
    expect(leakStopped).toBe(true);
    expect(emitted).not.toContain("{");
    expect(emitted).not.toContain('"query"');
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  });

  test("Hawk tool_calls 53 spaces chunk 1 after release holds the key", () => {
    const leak = `"tool_calls"${" ".repeat(53)}:`;
    const { emitted, leakStopped } = emitThrough([headedAnswer(80), ...splitBySize(leak, 1)]);
    expect(leakStopped).toBe(true);
    expect(emitted).not.toContain("tool_calls");
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  });

  test("after release, 8,000+ held prose that passes end checks is appended", () => {
    const prefix = headedAnswer(80);
    const extra = `\n${teachingWords(400)}`;
    const held = `{${" ".repeat(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT)}${extra}`;
    const { emitted, leakStopped } = emitThrough([prefix, held]);
    expect(leakStopped).toBe(false);
    expect(emitted).toContain(prefix);
    expect(emitted).toContain(extra.trim());
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  });

  test("after release, 8,000+ held tool-shaped text keeps 0 marker text", () => {
    const prefix = headedAnswer(80);
    const held = `{${" ".repeat(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT)}"name": "search_more_sources"}`;
    const { emitted, leakStopped } = emitThrough([prefix, held]);
    expect(leakStopped).toBe(true);
    expect(emitted).toContain("# Practice");
    expect(emitted).not.toContain("search_more_sources");
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
  });

  test("single push larger than 8,000 with a hold after the limit hides the marker", () => {
    const prefix = headedAnswer(80);
    const safe = `${teachingWords(200)}\n`;
    const pad = "x".repeat(Math.max(0, FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT + 50 - safe.length));
    const body = `${safe}${pad}{"name": "search_more_sources"}`;
    expect(body.length).toBeGreaterThan(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT);
    const { emitted, leakStopped } = emitThrough([prefix, body]);
    expect(leakStopped).toBe(true);
    expect(emitted).not.toContain("search_more_sources");
    expect(emitted).not.toMatch(WIDE_TOOL_SHAPE);
  });

  test("single push larger than 8,000 with no marker keeps the full text at end", () => {
    const prefix = headedAnswer(80);
    const extra = `${teachingWords(200)}\n${"y".repeat(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT)}`;
    const { emitted, leakStopped } = emitThrough([prefix, extra]);
    expect(leakStopped).toBe(false);
    expect(emitted).toContain(prefix);
    expect(emitted.endsWith("y".repeat(20))).toBe(true);
    expect(emitted.length).toBe(prefix.length + extra.length);
  });
});

function splitBySize(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    parts.push(text.slice(i, i + size));
  }
  return parts;
}

function emitFirstPass(chunks: string[]): string {
  const hold = new FirstPassCleanupHold();
  let emitted = "";
  for (const chunk of chunks) {
    emitted += hold.push(chunk);
  }
  emitted += hold.finish();
  return emitted;
}

describe("FirstPassCleanupHold", () => {
  test("item a: 2,000 dots in 1-character pushes finish under 100 ms", () => {
    const dots = ".".repeat(2000);
    const hold = new FirstPassCleanupHold();
    const started = process.hrtime.bigint();
    let emitted = "";
    for (const ch of dots) {
      emitted += hold.push(ch);
    }
    emitted += hold.finish();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    expect(ms).toBeLessThan(100);
    expect(emitted).toBe(dots);
  });

  // Busy shared CI can take more than 100 ms for linear work.
  // Quadratic work on 20,000 one-character pushes still misses 1000 ms by a wide margin.
  test("item a: 20,000 characters of prose in 1-character pushes finish under 1000 ms", () => {
    const prose = teachingWords(4000);
    expect(prose.length).toBeGreaterThan(20000);
    const hold = new FirstPassCleanupHold();
    const started = process.hrtime.bigint();
    let emitted = "";
    for (let i = 0; i < prose.length; i += 1) {
      emitted += hold.push(prose[i]);
    }
    emitted += hold.finish();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    expect(ms).toBeLessThan(1000);
    expect(emitted).toBe(prose);
    expect(hold.rawText()).toBe(prose);
  });

  test.each([1, 3])("item c: attribution line hold at chunk size %s", (size) => {
    const text = `${headedAnswer(40)}\n— "The Quiet Path" with a guest host, 1/12/2011\nMore teaching follows.\n`;
    const emitted = emitFirstPass(splitBySize(text, size));
    expect(emitted).toContain("— The Quiet Path with a guest host, 1/12/2011");
    expect(emitted).not.toContain('— "The Quiet Path"');
    expect(emitted).toContain("More teaching follows.");
  });

  test("item c: open quoted work name stays in the line hold", () => {
    expect(shouldHoldFirstPassOpenLine('— "The Quiet Path', false)).toBe(true);
    expect(shouldHoldFirstPassOpenLine('— "The Quiet Path" with a guest host, 1/12/2011', false)).toBe(false);
  });

  const PREFIXED_DASH_FORMS = ["> ", "- ", "* ", "1. ", "\t", "  "] as const;

  test.each(PREFIXED_DASH_FORMS.flatMap((prefix) => [1, 3].map((size) => [prefix, size] as const)))(
    "item a: prefixed dash line %j at chunk size %s keeps later text and strips quotes",
    (prefix, size) => {
      const text = `${headedAnswer(40)}\n${prefix}— "The Quiet Path", A. Teacher\nNext paragraph here.`;
      const emitted = emitFirstPass(splitBySize(text, size));
      const expected = stripQuotedTitlesFromAttributionLines(stripLeadingRetrievalNarration(text));
      expect(emitted).toBe(expected);
      expect(emitted).toContain(`${prefix}— The Quiet Path, A. Teacher`);
      expect(emitted).not.toContain(`${prefix}— "The Quiet Path"`);
      expect(emitted).toContain("Next paragraph here.");
    }
  );

  const TWO_NARRATION = `I'll pull stronger teaching passages. Let me fetch more sources about this. ${headedAnswer(40)}`;

  test.each([1, 3, TWO_NARRATION.length])("item b: two narration sentences at chunk size %s", (size) => {
    const emitted = emitFirstPass(splitBySize(TWO_NARRATION, size));
    const expected = stripQuotedTitlesFromAttributionLines(stripLeadingRetrievalNarration(TWO_NARRATION));
    expect(emitted).toBe(expected);
    expect(emitted).not.toMatch(/^I'll pull/i);
    expect(emitted).not.toMatch(/^Let me fetch/i);
    expect(emitted).toContain("# Practice");
  });

  const DOUBLE_MARKER_FORMS = ["- - ", "1. - ", "+ - ", "* * ", "- 1. "] as const;

  test.each(DOUBLE_MARKER_FORMS.flatMap((prefix) => [1, 3, 0].map((size) => [prefix, size] as const)))(
    "item e: double marker %j at chunk size %s strips quotes",
    (prefix, size) => {
      const text = `${headedAnswer(40)}\n${prefix}— "The Quiet Path", A. Teacher\nNext paragraph here.`;
      const chunks = size === 0 ? [text] : splitBySize(text, size);
      const emitted = emitFirstPass(chunks);
      const expected = stripQuotedTitlesFromAttributionLines(stripLeadingRetrievalNarration(text));
      expect(emitted).toBe(expected);
      expect(emitted).toContain(`${prefix}— The Quiet Path, A. Teacher`);
      expect(emitted).not.toContain(`${prefix}— "The Quiet Path"`);
      expect(emitted).toContain("Next paragraph here.");
    }
  );

  const FIVE_NARRATION = [
    "I'll pull stronger teaching passages.",
    "Let me fetch more sources about this.",
    "I'll search for more sources.",
    "I'll gather richer sources for this question.",
    "Let me retrieve more passages now.",
    headedAnswer(40),
  ].join(" ");

  test.each([1, 3, FIVE_NARRATION.length])("item e: five narration sentences at chunk size %s", (size) => {
    const emitted = emitFirstPass(splitBySize(FIVE_NARRATION, size));
    const expected = stripQuotedTitlesFromAttributionLines(stripLeadingRetrievalNarration(FIVE_NARRATION));
    expect(emitted).toBe(expected);
    expect(emitted).not.toMatch(/^I'll pull/i);
    expect(emitted).toMatch(/^Let me retrieve more passages now\./i);
    expect(emitted).toContain("# Practice");
  });

  test("item c: prefix check failure sends the rest of the text as is", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const first = headedAnswer(40);
    const rest = "\nNext paragraph here.";
    const hold = new FirstPassCleanupHold();
    let emitted = "";
    try {
      for (const ch of first) {
        emitted += hold.push(ch);
      }
      setFirstPassLineStripForTest(() => "\n");
      emitted += hold.push(rest);
      emitted += hold.finish();
    } finally {
      setFirstPassLineStripForTest(null);
    }
    expect(emitted).toBe(`${first}${rest}`);
    expect(emitted).toContain("Next paragraph here.");
    expect(warn).toHaveBeenCalledWith("⚠️ First-pass cleanup hold prefix check failed. Keep the sent text.");
    for (const [, arg] of warn.mock.calls) {
      expect(String(arg ?? "")).not.toContain("Practice");
    }
    warn.mockRestore();
  });

  test("item g: 20,000-space line releases quickly and shown equals saved", () => {
    const text = `${headedAnswer(40)}\n${" ".repeat(20000)}\nMore teaching follows.`;
    const hold = new FirstPassCleanupHold();
    const started = process.hrtime.bigint();
    let emitted = "";
    for (let i = 0; i < text.length; i += 1) {
      emitted += hold.push(text[i]);
    }
    emitted += hold.finish();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    // Busy shared CI can take more than 100 ms for linear 20k one-character pushes.
    expect(ms).toBeLessThan(1000);
    expect(emitted).toBe(text);
    expect(emitted).toBe(hold.rawText());
  });

  test("item g: 20,000-digit line releases quickly and shown equals saved", () => {
    const text = `${headedAnswer(40)}\n${"1".repeat(20000)}\nMore teaching follows.`;
    const hold = new FirstPassCleanupHold();
    const started = process.hrtime.bigint();
    let emitted = "";
    for (let i = 0; i < text.length; i += 1) {
      emitted += hold.push(text[i]);
    }
    emitted += hold.finish();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    // Busy shared CI can take more than 100 ms for linear 20k one-character pushes.
    expect(ms).toBeLessThan(1000);
    expect(emitted).toBe(text);
    expect(emitted).toBe(hold.rawText());
  });

  test("item e: fuzz hold vs flag-off cleanup, 2,000 cases, under 10 s", () => {
    const prefixes = [
      "> ",
      "- ",
      "* ",
      "1. ",
      "\t",
      "  ",
      "",
      "+ ",
      "10. ",
      "1) ",
      "> > ",
      "- - ",
      "1. - ",
      "+ - ",
      "* * ",
      "- 1. ",
    ];
    const narrations = [
      "I'll pull stronger teaching passages.",
      "Let me fetch more sources about this.",
      "I'll search for more sources.",
      "I'll gather richer sources for this question.",
      "Let me retrieve more passages now.",
      "I'll look for more articles on this.",
    ];
    const quoteOpeners = ['"', "\u201c", "\u201e", "\u00ab", "'"];
    const quoteClosers: Record<string, string> = {
      '"': '"',
      "\u201c": "\u201d",
      "\u201e": "\u201d",
      "\u00ab": "\u00bb",
      "'": "'",
    };
    const tails = ["\nNext paragraph here.", "\nMore teaching follows.", "\nSee also the notes.", ""];
    const chunkSizes = [1, 3, 7, 0];
    let seed = 9790259;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      return (seed >>> 0) / 4294967296;
    };
    const started = process.hrtime.bigint();
    let diffs = 0;
    let cases = 0;
    for (let i = 0; i < 500; i += 1) {
      const prefix = prefixes[i % prefixes.length];
      const narrCount = i % 7;
      const body = headedAnswer(30 + (i % 20));
      const narr = narrations.slice(0, narrCount).join(" ");
      const open = quoteOpeners[i % quoteOpeners.length];
      const close = quoteClosers[open];
      const nl = i % 5 === 0 ? "\r\n" : "\n";
      const dashCount = rand() > 0.4 ? 1 + Math.floor(rand() * 2) : 0;
      let dash = "";
      for (let d = 0; d < dashCount; d += 1) {
        dash += `${nl}${prefix}— ${open}The Quiet Path${close}, A. Teacher`;
      }
      const tail = tails[Math.floor(rand() * tails.length)].replace(/\n/g, nl);
      const raw = `${narr ? `${narr} ` : ""}${body}${dash}${tail}`;
      const expected = stripQuotedTitlesFromAttributionLines(stripLeadingRetrievalNarration(raw));
      for (const size of chunkSizes) {
        const got = emitFirstPass(size === 0 ? [raw] : splitBySize(raw, size));
        cases += 1;
        if (got !== expected) {
          diffs += 1;
        }
      }
    }
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    console.log(`fuzz diffs=${diffs} cases=${cases} ms=${ms.toFixed(1)}`);
    expect(cases).toBeGreaterThanOrEqual(2000);
    expect(ms).toBeLessThan(10000);
    expect(diffs).toBe(0);
  });
});
