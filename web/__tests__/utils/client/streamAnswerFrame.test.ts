import fs from "fs";
import path from "path";
import {
  applyStreamAnswerFrame,
  buildChatApiRequestBody,
  streamFollowUpOptionFromSiteFlag,
} from "@/utils/client/chatPageUtils";
import { getEnableFollowUpStreaming } from "@/utils/client/siteConfig";
import type { SiteConfig } from "@/types/siteConfig";

const INDEX_SOURCE = fs.readFileSync(path.join(__dirname, "../../../src/pages/index.tsx"), "utf8");

describe("web chat stream replace frame", () => {
  test("replace frame sets the web client text and does not append", () => {
    let text = "held-prose";
    text = applyStreamAnswerFrame(text, { token: "Hello" });
    expect(text).toBe("held-proseHello");

    text = applyStreamAnswerFrame(text, { replace: true, token: "Follow-up answer" });
    expect(text).toBe("Follow-up answer");
  });

  test("status handling stays separate from replace", () => {
    let text = "held";
    const statusFrame = { status: "retrieving_more_sources" as const, token: undefined };
    text = applyStreamAnswerFrame(text, statusFrame);
    expect(text).toBe("held");

    text = applyStreamAnswerFrame(text, { replace: true, token: "New" });
    expect(text).toBe("New");
  });
});

describe("web chat request body helper", () => {
  test("does not send streamFollowUp by default", () => {
    expect(buildChatApiRequestBody({ question: "Q", metricsId: "id-1" })).toEqual({
      question: "Q",
      metricsId: "id-1",
    });
    expect(buildChatApiRequestBody({ question: "Q" }, { streamFollowUp: false })).toEqual({
      question: "Q",
    });
  });

  test("adds streamFollowUp only when the option is true", () => {
    expect(buildChatApiRequestBody({ question: "Q" }, { streamFollowUp: true })).toEqual({
      question: "Q",
      streamFollowUp: true,
    });
  });

  test("index uses the helper in each stream reader and maps the site flag", () => {
    expect(INDEX_SOURCE).toMatch(/applyStreamAnswerFrame\(/);
    const helperCalls = INDEX_SOURCE.match(/applyStreamAnswerFrame\(/g) || [];
    expect(helperCalls.length).toBe(3);
    expect(INDEX_SOURCE).not.toMatch(/streamFollowUp:\s*true/);
    expect(INDEX_SOURCE).toMatch(/buildChatApiRequestBody\(/);
    const bodyCalls = INDEX_SOURCE.match(/buildChatApiRequestBody\(/g) || [];
    expect(bodyCalls.length).toBe(3);
    const flagCalls = INDEX_SOURCE.match(/streamFollowUpOptionFromSiteFlag\(getEnableFollowUpStreaming\(siteConfig\)\)/g) || [];
    expect(flagCalls.length).toBe(3);
  });

  test("index chat requests omit client sourceCount so the server uses the default", () => {
    expect(INDEX_SOURCE).not.toMatch(/sourceCount:/);
    expect(INDEX_SOURCE).not.toMatch(/sourceCountRef/);
    expect(INDEX_SOURCE).not.toMatch(/setSourceCount/);
  });
});

describe("web chat site-config streamFollowUp wiring", () => {
  test("enabled flag adds streamFollowUp true", () => {
    expect(getEnableFollowUpStreaming({ enableFollowUpStreaming: true } as SiteConfig)).toBe(true);
    expect(buildChatApiRequestBody({ question: "Q" }, streamFollowUpOptionFromSiteFlag(true))).toEqual({
      question: "Q",
      streamFollowUp: true,
    });
  });

  test("disabled flag omits streamFollowUp", () => {
    expect(getEnableFollowUpStreaming({ enableFollowUpStreaming: false } as SiteConfig)).toBe(false);
    expect(streamFollowUpOptionFromSiteFlag(false)).toBeUndefined();
    expect(buildChatApiRequestBody({ question: "Q" }, streamFollowUpOptionFromSiteFlag(false))).toEqual({
      question: "Q",
    });
  });

  test("omitted flag omits streamFollowUp", () => {
    expect(getEnableFollowUpStreaming({} as SiteConfig)).toBe(false);
    expect(streamFollowUpOptionFromSiteFlag(undefined)).toBeUndefined();
    expect(buildChatApiRequestBody({ question: "Q" }, streamFollowUpOptionFromSiteFlag(undefined))).toEqual({
      question: "Q",
    });
  });
});
