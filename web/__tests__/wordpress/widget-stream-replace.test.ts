/**
 * @jest-environment jsdom
 */
import fs from "fs";
import path from "path";
import vm from "vm";

const PLUGIN_DIR = path.resolve(__dirname, "../../../wordpress/plugins/ananda-ai-chatbot");
const CHATBOT_JS = path.join(PLUGIN_DIR, "assets/js/chatbot.js");

type WidgetHelpers = {
  aichatbotApplyWidgetAnswerFrame: (
    accumulated: string,
    jsonData: Record<string, unknown>
  ) => string;
  aichatbotRenderWidgetAnswerFrame: (
    accumulated: string,
    jsonData: Record<string, unknown>,
    renderMarkdown: (text: string) => string
  ) => { accumulatedResponse: string; html: string | null };
  aichatbotShouldSendStreamFollowUp: (flag: unknown) => boolean;
  aichatbotApplyStreamFollowUpToBody: (
    body: Record<string, unknown>,
    flag: unknown
  ) => Record<string, unknown>;
  aichatbotReadEnableFollowUpStreamingFromFlags: (data: unknown) => boolean;
  aichatbotWidgetRetrievingMoreSourcesStatusText: (data: unknown) => string;
  aichatbotGatheringAdditionalSourcesText: string;
};

function loadWidgetHelpers(): WidgetHelpers {
  const code = fs.readFileSync(CHATBOT_JS, "utf8");
  const helper = code.slice(0, code.indexOf("function initChatbot()"));
  const context = { window: {} as Partial<WidgetHelpers> };
  vm.createContext(context);
  vm.runInContext(helper, context);
  expect(context.window.aichatbotApplyWidgetAnswerFrame).toEqual(expect.any(Function));
  expect(context.window.aichatbotRenderWidgetAnswerFrame).toEqual(expect.any(Function));
  expect(context.window.aichatbotShouldSendStreamFollowUp).toEqual(expect.any(Function));
  expect(context.window.aichatbotApplyStreamFollowUpToBody).toEqual(expect.any(Function));
  expect(context.window.aichatbotReadEnableFollowUpStreamingFromFlags).toEqual(expect.any(Function));
  expect(context.window.aichatbotWidgetRetrievingMoreSourcesStatusText).toEqual(expect.any(Function));
  return context.window as WidgetHelpers;
}

describe("WordPress widget stream replace frame", () => {
  test("replace frame sets the widget text and does not append", () => {
    const { aichatbotApplyWidgetAnswerFrame } = loadWidgetHelpers();
    let text = "held-prose";
    text = aichatbotApplyWidgetAnswerFrame(text, { token: "Hello" });
    expect(text).toBe("held-proseHello");

    text = aichatbotApplyWidgetAnswerFrame(text, { replace: true, token: "Follow-up answer" });
    expect(text).toBe("Follow-up answer");
  });

  test("status text helper uses localized string then generic fallback", () => {
    const { aichatbotWidgetRetrievingMoreSourcesStatusText, aichatbotGatheringAdditionalSourcesText } =
      loadWidgetHelpers();
    expect(aichatbotGatheringAdditionalSourcesText).toBe("Gathering additional sources...");
    expect(aichatbotWidgetRetrievingMoreSourcesStatusText(undefined)).toBe(
      "Gathering additional sources..."
    );
    expect(aichatbotWidgetRetrievingMoreSourcesStatusText({})).toBe("Gathering additional sources...");
    expect(
      aichatbotWidgetRetrievingMoreSourcesStatusText({ retrievingMoreSourcesStatusText: "  Custom status.  " })
    ).toBe("Custom status.");
  });

  test("widget ignores unknown status and unknown fields and still appends tokens", () => {
    const { aichatbotApplyWidgetAnswerFrame } = loadWidgetHelpers();
    let text = "";
    text = aichatbotApplyWidgetAnswerFrame(text, {
      status: "unknown_status",
      extra: 1,
      token: "Hi",
    });
    text = aichatbotApplyWidgetAnswerFrame(text, {
      foo: "bar",
      token: " there",
    });
    expect(text).toBe("Hi there");
  });

  test("widget with replace support rebuilds the message once and renders markdown once", () => {
    const { aichatbotRenderWidgetAnswerFrame } = loadWidgetHelpers();
    const renderMarkdown = jest.fn((text: string) => `<p>${text}</p>`);
    const result = aichatbotRenderWidgetAnswerFrame(
      "held-prose",
      { replace: true, token: "Follow-up answer" },
      renderMarkdown
    );
    expect(result.accumulatedResponse).toBe("Follow-up answer");
    expect(result.html).toBe("<p>Follow-up answer</p>");
    expect(renderMarkdown).toHaveBeenCalledTimes(1);
    expect(renderMarkdown).toHaveBeenCalledWith("Follow-up answer");
  });

  test("replace frame with no token makes the visible text empty", () => {
    const { aichatbotRenderWidgetAnswerFrame } = loadWidgetHelpers();
    const renderMarkdown = jest.fn((text: string) => text);
    const messageContent = document.createElement("div");
    messageContent.textContent = "old answer";

    const result = aichatbotRenderWidgetAnswerFrame("old answer", { replace: true }, renderMarkdown);

    expect(result.accumulatedResponse).toBe("");
    expect(renderMarkdown).toHaveBeenCalledTimes(1);
    expect(renderMarkdown).toHaveBeenCalledWith("");
    expect(result.html).toBe("");
    if (result.html !== null) {
      messageContent.innerHTML = result.html;
    }
    expect(messageContent.textContent).toBe("");
  });

  test("stream reader redraws outside the token-only block", () => {
    const source = fs.readFileSync(CHATBOT_JS, "utf8");
    const start = source.indexOf("Handle token updates");
    const end = source.indexOf("Handle suggestions");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const reader = source.slice(start, end);
    const tokenIf = reader.indexOf("if (jsonData.token)");
    const redraw = reader.indexOf("messageContent.innerHTML = frameResult.html");
    expect(tokenIf).toBeGreaterThan(-1);
    expect(redraw).toBeGreaterThan(tokenIf);
    const tokenBlock = reader.slice(tokenIf, redraw);
    expect(tokenBlock).toMatch(/firstTokenReceived = true/);
    expect(reader.slice(redraw - 80, redraw)).not.toMatch(/if \(jsonData\.token\)/);
  });

  test("does not send streamFollowUp by default", () => {
    const source = fs.readFileSync(CHATBOT_JS, "utf8");
    expect(source).toMatch(/function buildChatRequestBody\(uuid/);
    expect(source).toMatch(/applyStreamFollowUpToBody\(body, enableFollowUpStreaming\)/);
    expect(source).toMatch(/body: buildChatRequestBody\(uuid\)/);
    expect(source).toMatch(/\/api\/siteFlags/);
    expect(source).toMatch(/await siteFlagsPromise/);
    expect(source).not.toMatch(/streamFollowUp:\s*true/);
  });
});

describe("WordPress widget site-config streamFollowUp wiring", () => {
  test("enabled flag adds streamFollowUp true", () => {
    const { aichatbotReadEnableFollowUpStreamingFromFlags, aichatbotApplyStreamFollowUpToBody } =
      loadWidgetHelpers();
    expect(aichatbotReadEnableFollowUpStreamingFromFlags({ enableFollowUpStreaming: true })).toBe(true);
    expect(aichatbotApplyStreamFollowUpToBody({ question: "Q" }, true)).toEqual({
      question: "Q",
      streamFollowUp: true,
    });
  });

  test("disabled flag omits streamFollowUp", () => {
    const {
      aichatbotReadEnableFollowUpStreamingFromFlags,
      aichatbotApplyStreamFollowUpToBody,
      aichatbotShouldSendStreamFollowUp,
    } = loadWidgetHelpers();
    expect(aichatbotReadEnableFollowUpStreamingFromFlags({ enableFollowUpStreaming: false })).toBe(false);
    expect(aichatbotShouldSendStreamFollowUp(false)).toBe(false);
    expect(aichatbotApplyStreamFollowUpToBody({ question: "Q" }, false)).toEqual({ question: "Q" });
  });

  test("omitted flag omits streamFollowUp", () => {
    const {
      aichatbotReadEnableFollowUpStreamingFromFlags,
      aichatbotApplyStreamFollowUpToBody,
      aichatbotShouldSendStreamFollowUp,
    } = loadWidgetHelpers();
    expect(aichatbotReadEnableFollowUpStreamingFromFlags(undefined)).toBe(false);
    expect(aichatbotReadEnableFollowUpStreamingFromFlags({})).toBe(false);
    expect(aichatbotShouldSendStreamFollowUp(undefined)).toBe(false);
    expect(aichatbotApplyStreamFollowUpToBody({ question: "Q" }, undefined)).toEqual({ question: "Q" });
  });
});
