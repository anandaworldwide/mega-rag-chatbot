/**
 * @jest-environment jsdom
 */
import fs from "fs";
import path from "path";
import vm from "vm";

const PLUGIN_DIR = fs
  .readdirSync(path.resolve(__dirname, "../../../wordpress/plugins"))
  .map((name) => path.resolve(__dirname, "../../../wordpress/plugins", name))
  .find((dir) => fs.existsSync(path.join(dir, "assets/js/chatbot.js")));
if (!PLUGIN_DIR) {
  throw new Error("WordPress chatbot.js not found");
}
const CHATBOT_JS = path.join(PLUGIN_DIR, "assets/js/chatbot.js");

type WidgetHelpers = {
  aichatbotMarkWidgetSaveFailed: (botMessage: HTMLElement | null) => void;
};

function loadWidgetHelpers(): WidgetHelpers {
  const code = fs.readFileSync(CHATBOT_JS, "utf8");
  const helper = code.slice(0, code.indexOf("function initChatbot()"));
  const context = { window: {} as Partial<WidgetHelpers>, document };
  vm.createContext(context);
  vm.runInContext(helper, context);
  expect(context.window.aichatbotMarkWidgetSaveFailed).toEqual(expect.any(Function));
  return context.window as WidgetHelpers;
}

describe("WordPress widget saveFailed", () => {
  test("shows a short error and does not add vote buttons", () => {
    const { aichatbotMarkWidgetSaveFailed } = loadWidgetHelpers();
    const botMessage = document.createElement("div");
    aichatbotMarkWidgetSaveFailed(botMessage);

    expect(botMessage.getAttribute("data-save-failed")).toBe("true");
    expect(botMessage.querySelector(".aichatbot-save-failed")?.textContent).toBe("Could not save this answer.");
    expect(botMessage.querySelector(".aichatbot-vote-buttons")).toBeNull();
  });
});
