/**
 * @jest-environment jsdom
 */
import fs from "fs";
import path from "path";
import vm from "vm";

const PLUGINS_ROOT = path.resolve(__dirname, "../../../wordpress/plugins");
const PLUGIN_DIR = fs
  .readdirSync(PLUGINS_ROOT)
  .map((name) => path.join(PLUGINS_ROOT, name))
  .find((dir) => fs.existsSync(path.join(dir, "assets/js/chatbot.js")));
if (!PLUGIN_DIR) {
  throw new Error("WordPress chatbot.js not found under wordpress/plugins");
}
const CHATBOT_JS = path.join(PLUGIN_DIR, "assets/js/chatbot.js");

type PendingDocActions = {
  noteAllocated: (docId: string) => void;
  markSaved: (docId: string) => void;
  markFailed: (docId: string) => void;
  flush: (docId: string) => void;
  runWhenSaved: (docId: string, action: () => void) => boolean;
  getState: (docId: string) => string | undefined;
  reset: () => void;
};

type WidgetHelpers = {
  aichatbotCreatePendingDocActions: () => PendingDocActions;
  aichatbotHideVoteButtonsForDoc: (root: ParentNode, docId: string) => boolean;
  aichatbotSetVoteButtonsPending: (root: ParentNode, docId: string, pending: boolean) => void;
};

function loadWidgetHelpers(): WidgetHelpers {
  const code = fs.readFileSync(CHATBOT_JS, "utf8");
  const helper = code.slice(0, code.indexOf("function initChatbot()"));
  const context = { window: {} as Partial<WidgetHelpers> };
  vm.createContext(context);
  vm.runInContext(helper, context);
  expect(context.window.aichatbotCreatePendingDocActions).toEqual(expect.any(Function));
  expect(context.window.aichatbotHideVoteButtonsForDoc).toEqual(expect.any(Function));
  return context.window as WidgetHelpers;
}

describe("WordPress widget pending doc actions", () => {
  test("runs a vote queued before saved once saved arrives", () => {
    const { aichatbotCreatePendingDocActions } = loadWidgetHelpers();
    const pending = aichatbotCreatePendingDocActions();
    const runs: string[] = [];
    pending.noteAllocated("widget-doc-1");

    expect(pending.runWhenSaved("widget-doc-1", () => runs.push("vote"))).toBe(true);
    expect(runs).toEqual([]);

    pending.markSaved("widget-doc-1");
    expect(runs).toEqual(["vote"]);
    expect(pending.getState("widget-doc-1")).toBe("saved");
  });

  test("cancels a queued vote on save failed and hides vote buttons", () => {
    const { aichatbotCreatePendingDocActions, aichatbotHideVoteButtonsForDoc } = loadWidgetHelpers();
    const pending = aichatbotCreatePendingDocActions();
    const runs: string[] = [];
    pending.noteAllocated("widget-doc-2");
    expect(pending.runWhenSaved("widget-doc-2", () => runs.push("vote"))).toBe(true);

    pending.markFailed("widget-doc-2");
    expect(runs).toEqual([]);
    expect(pending.runWhenSaved("widget-doc-2", () => runs.push("late"))).toBe(false);

    const root = document.createElement("div");
    root.innerHTML =
      '<div data-doc-id="widget-doc-2"><div class="aichatbot-vote-buttons"><button class="aichatbot-vote-button">up</button></div></div>';
    expect(aichatbotHideVoteButtonsForDoc(root, "widget-doc-2")).toBe(true);
    expect(root.querySelector(".aichatbot-vote-buttons")).toBeNull();
  });

  test("runs immediately for a historical docId that is not awaiting save", () => {
    const { aichatbotCreatePendingDocActions } = loadWidgetHelpers();
    const pending = aichatbotCreatePendingDocActions();
    const runs: string[] = [];
    expect(pending.runWhenSaved("old-doc", () => runs.push("vote"))).toBe(true);
    expect(runs).toEqual(["vote"]);
  });

  test("keeps only the last queued vote per docId", () => {
    const { aichatbotCreatePendingDocActions } = loadWidgetHelpers();
    const pending = aichatbotCreatePendingDocActions();
    const runs: string[] = [];
    pending.noteAllocated("widget-last");
    pending.runWhenSaved("widget-last", () => runs.push("first"));
    pending.runWhenSaved("widget-last", () => runs.push("second"));
    pending.markSaved("widget-last");
    expect(runs).toEqual(["second"]);
  });

  test("flush runs the last vote and later clicks run immediately", () => {
    const { aichatbotCreatePendingDocActions } = loadWidgetHelpers();
    const pending = aichatbotCreatePendingDocActions();
    const runs: string[] = [];
    pending.noteAllocated("widget-flush");
    pending.runWhenSaved("widget-flush", () => runs.push("queued"));
    pending.flush("widget-flush");
    expect(runs).toEqual(["queued"]);
    expect(pending.getState("widget-flush")).toBeUndefined();
    pending.runWhenSaved("widget-flush", () => runs.push("direct"));
    expect(runs).toEqual(["queued", "direct"]);
  });
});
