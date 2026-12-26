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
};

function loadWidgetHelpers(): WidgetHelpers {
  const code = fs.readFileSync(CHATBOT_JS, "utf8");
  const helper = code.slice(0, code.indexOf("function initChatbot()"));
  const context = { window: {} as Partial<WidgetHelpers> };
  vm.createContext(context);
  vm.runInContext(helper, context);
  expect(context.window.aichatbotApplyWidgetAnswerFrame).toEqual(expect.any(Function));
  expect(context.window.aichatbotRenderWidgetAnswerFrame).toEqual(expect.any(Function));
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

  test("does not send streamFollowUp by default", () => {
    const source = fs.readFileSync(CHATBOT_JS, "utf8");
    expect(source).toMatch(/function buildChatRequestBody\(uuid/);
    expect(source).toMatch(/options && options\.streamFollowUp === true/);
    expect(source).toMatch(/body: buildChatRequestBody\(uuid\)/);
    expect(source).not.toMatch(/streamFollowUp:\s*true/);
  });
});
