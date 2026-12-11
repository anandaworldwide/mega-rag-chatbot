/** @jest-environment node */

import {
  FOLLOW_UP_STREAM_PREFIX_WORD_COUNT,
  FollowUpStreamGate,
  containsConfirmedToolShapedText,
  countFollowUpWords,
  trimmedStartsWithFullHoldShape,
} from "@/utils/server/followUpStreamGate";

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

  const WIDE_TOOL_SHAPE =
    /search_more_sources|get_adjacent_chunks|\{\s*"|\[\s*\{|<[A-Za-z/]|```/;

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
});
