/**
 * @jest-environment jsdom
 *
 * Provider credit/quota errors must not show the WordPress-unreachable text
 * on the Vivek widget. Luca shows the chatbot-unavailable sentence.
 */
import fs from "fs";
import path from "path";
import { CHATBOT_UNAVAILABLE_USER_MESSAGE } from "@/utils/server/errorSanitization";

const PLUGIN_DIR = fs
  .readdirSync(path.resolve(__dirname, "../../../wordpress/plugins"))
  .map((name) => path.resolve(__dirname, "../../../wordpress/plugins", name))
  .find((dir) => fs.existsSync(path.join(dir, "assets/js/chatbot.js")));
if (!PLUGIN_DIR) {
  throw new Error("WordPress chatbot.js not found");
}
const CHATBOT_JS = path.join(PLUGIN_DIR, "assets/js/chatbot.js");

const XAI_QUOTA_ERROR =
  '403 "Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has either used all available credits or reached its monthly spending limit."';

function widgetMarkup(): string {
  return `
    <div id="aichatbot-bubble"></div>
    <div id="aichatbot-window" style="display:none;">
      <div id="aichatbot-header">
        <h3>Vivek</h3>
        <div class="aichatbot-header-controls">
          <span id="aichatbot-close"></span>
        </div>
      </div>
      <div id="aichatbot-messages"></div>
      <div id="aichatbot-input-container">
        <textarea id="aichatbot-input" rows="1"></textarea>
        <button id="aichatbot-send" type="button">Send</button>
      </div>
    </div>
  `;
}

function encodeSse(payload: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n`);
}

function mockSseResponse(payload: Record<string, unknown>) {
  const chunk = encodeSse(payload);
  let sent = false;
  return {
    ok: true,
    status: 200,
    headers: {
      get(name: string) {
        return name.toLowerCase() === "content-type" ? "text/event-stream" : null;
      },
    },
    body: {
      getReader() {
        return {
          async read() {
            if (sent) {
              return { done: true, value: undefined };
            }
            sent = true;
            return { done: false, value: chunk };
          },
        };
      },
    },
  };
}

function skipLongTimers() {
  const nativeSetTimeout = global.setTimeout.bind(global);
  jest.spyOn(global, "setTimeout").mockImplementation((handler, delay, ...args) => {
    if (typeof delay === "number" && delay >= 1000) {
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }
    return nativeSetTimeout(handler as TimerHandler, delay as number, ...args);
  });
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if (predicate()) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  throw new Error(label);
}

function errorBoxText(): string {
  const box = document.querySelector(".aichatbot-error-message");
  return (box?.textContent ?? "").replace(/\s+/g, " ").trim();
}

async function renderWidgetQuotaError(payload: Record<string, unknown>): Promise<string> {
  skipLongTimers();
  document.body.innerHTML = widgetMarkup();
  sessionStorage.clear();
  localStorage.clear();

  const getToken = jest.fn(async () => "test-jwt");
  const fetchWithAuth = jest.fn(async () => mockSseResponse(payload));
  const data = {
    ajaxUrl: "https://example.com/wp-admin/admin-ajax.php",
    nonce: "test-nonce",
    vercelUrl: "https://example.test",
    enableIntercom: "0",
  };

  Object.assign(globalThis, { aichatbotData: data, getToken });
  Object.assign(window, {
    aichatbotData: data,
    aichatbotInitialized: false,
    getToken,
    aichatbotAuth: {
      getToken,
      fetchWithAuth,
      getVisitorUuid: () => "00000000-0000-4000-8000-000000000001",
    },
  });
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => ({}),
  }) as unknown as typeof fetch;

  window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));

  const input = document.getElementById("aichatbot-input") as HTMLTextAreaElement;
  const sendButton = document.getElementById("aichatbot-send") as HTMLButtonElement;
  input.value = "How do I meditate?";
  sendButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  await waitUntil(() => errorBoxText().length > 0, "widget quota error did not render");
  return errorBoxText();
}

describe("Vivek widget provider quota error", () => {
  const nativeFetch = global.fetch;

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = nativeFetch;
    document.body.innerHTML = "";
  });

  it("shows the Luca unavailable sentence, not the WordPress-unreachable text", async () => {
    const shown = await renderWidgetQuotaError({
      error: CHATBOT_UNAVAILABLE_USER_MESSAGE,
      type: "llm_quota",
    });

    expect(shown).toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);
    expect(shown).not.toMatch(/could not reach WordPress/i);
    expect(shown).not.toContain("backend is temporarily down");
    expect(shown).not.toContain("9bd216ec");
    expect(shown).not.toContain(XAI_QUOTA_ERROR);
  });
});
