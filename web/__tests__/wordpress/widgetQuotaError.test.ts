/**
 * @jest-environment jsdom
 *
 * Provider quota errors must show the Luca unavailable sentence.
 * A blocked WordPress token AJAX must show that same sentence.
 * The widget must not show WordPress-unreachable or backend-down copy.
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
const CHATBOT_AUTH_JS = path.join(PLUGIN_DIR, "assets/js/chatbot-auth.js");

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

const TOKEN_HTML_403_BODY =
  "<!DOCTYPE html><html><head><title>Attention Required</title></head><body>blocked</body></html>";

async function sendWidgetMessage(label: string): Promise<string> {
  const input = document.getElementById("aichatbot-input") as HTMLTextAreaElement;
  const sendButton = document.getElementById("aichatbot-send") as HTMLButtonElement;
  input.value = "How do I meditate?";
  sendButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  await waitUntil(() => errorBoxText().length > 0, label);
  return errorBoxText();
}

function installWidgetGlobals(data: Record<string, string>) {
  skipLongTimers();
  document.body.innerHTML = widgetMarkup();
  sessionStorage.clear();
  localStorage.clear();
  Object.assign(globalThis, { aichatbotData: data });
  Object.assign(window, {
    aichatbotData: data,
    aichatbotInitialized: false,
  });
}

async function renderWidgetTokenHtml403(): Promise<string> {
  const data = {
    ajaxUrl: "https://example.com/wp-admin/admin-ajax.php",
    nonce: "test-nonce",
    vercelUrl: "https://example.test",
    enableIntercom: "0",
  };
  installWidgetGlobals(data);

  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("aichatbot_get_token")) {
      return {
        ok: false,
        status: 403,
        headers: {
          get(name: string) {
            return name.toLowerCase() === "content-type" ? "text/html; charset=UTF-8" : null;
          },
        },
        text: async () => TOKEN_HTML_403_BODY,
      } as unknown as Response;
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;

  window.eval(fs.readFileSync(CHATBOT_AUTH_JS, "utf8"));
  const authGetToken = (window as Window & { aichatbotAuth?: { getToken: () => Promise<string> } })
    .aichatbotAuth?.getToken;
  if (typeof authGetToken !== "function") {
    throw new Error("chatbot-auth.js did not export getToken");
  }
  Object.assign(globalThis, { getToken: authGetToken });
  Object.assign(window, { getToken: authGetToken });

  window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
  return sendWidgetMessage("widget token HTML 403 error did not render");
}

async function renderWidgetThrownError(error: Error): Promise<string> {
  jest.restoreAllMocks();
  skipLongTimers();
  document.body.innerHTML = widgetMarkup();
  sessionStorage.clear();
  localStorage.clear();

  const getToken = jest.fn(async () => {
    throw error;
  });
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
      fetchWithAuth: jest.fn(),
      getVisitorUuid: () => "00000000-0000-4000-8000-000000000001",
    },
  });
  global.fetch = jest.fn() as unknown as typeof fetch;

  window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
  return sendWidgetMessage("widget thrown error did not render");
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
    const unavailableMatches = shown.match(/The chatbot is temporarily unavailable\. Please try again later\./g);
    const supportMatches = shown.match(/Need help\? Click here for support/gi);

    expect(shown).toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);
    expect(unavailableMatches).toHaveLength(1);
    expect(supportMatches).toHaveLength(1);
    expect(shown).not.toMatch(/could not reach WordPress/i);
    expect(shown).not.toContain("backend is temporarily down");
    expect(shown).not.toContain("9bd216ec");
    expect(shown).not.toContain(XAI_QUOTA_ERROR);
  });
});

describe("Vivek widget HTML 403 token endpoint", () => {
  const nativeFetch = global.fetch;

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = nativeFetch;
    document.body.innerHTML = "";
    delete (globalThis as { getToken?: unknown }).getToken;
  });

  it("shows the Luca unavailable sentence and support line once, not WordPress-unreachable or backend-down", async () => {
    const shown = await renderWidgetTokenHtml403();
    const unavailableMatches = shown.match(/The chatbot is temporarily unavailable\. Please try again later\./g);

    expect(shown).toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);
    expect(unavailableMatches).toHaveLength(1);
    expect(shown.match(/Need help\? Click here for support/gi)).toHaveLength(1);
    expect(shown).not.toMatch(/could not reach WordPress/i);
    expect(shown).not.toContain("backend is temporarily down");
    expect(shown).not.toContain("Service Unavailable");
  });
});

describe("Vivek widget other error paths", () => {
  const nativeFetch = global.fetch;

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = nativeFetch;
    document.body.innerHTML = "";
    delete (globalThis as { getToken?: unknown }).getToken;
  });

  it("pins configuration, invalid nonce, backend_unavailable, and generic error text", async () => {
    const siteError = new Error('Site mismatch: You\'re trying to connect to "wrong-site" but this is "default"');
    const siteShown = await renderWidgetThrownError(siteError);
    expect(siteShown).toContain("Configuration Error:");
    expect(siteShown).toContain('Site mismatch: You\'re trying to connect to "wrong-site" but this is "default"');
    expect(siteShown).toContain("Please contact the site administrator to update the chatbot settings.");
    expect(siteShown).toMatch(/Need help\? Click here for support/i);
    expect(siteShown).not.toContain("backend is temporarily down");
    expect(siteShown).not.toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);

    const nonceError = Object.assign(new Error("Invalid security token. Please reload the page to continue."), {
      name: "ChatbotNonceError",
      code: "invalid_nonce",
    });
    const nonceShown = await renderWidgetThrownError(nonceError);
    expect(nonceShown).toContain("Error: Invalid security token. Please reload the page to continue.");
    expect(nonceShown).toContain("If this problem persists, please contact support.");
    expect(nonceShown).toMatch(/Need help\? Click here for support/i);
    expect(nonceShown).not.toContain("Configuration Error:");
    expect(nonceShown).not.toContain("backend is temporarily down");
    expect(nonceShown).not.toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);

    const backendError = Object.assign(new Error("backend unavailable"), {
      code: "backend_unavailable",
    });
    const backendShown = await renderWidgetThrownError(backendError);
    expect(backendShown).toContain("Service Unavailable: The chatbot backend is temporarily down.");
    expect(backendShown).toContain("Please try again in a few minutes.");
    expect(backendShown).toMatch(/Need help\? Click here for support/i);
    expect(backendShown).not.toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);
    expect(backendShown).not.toMatch(/could not reach WordPress/i);

    const genericShown = await renderWidgetThrownError(new Error("Something went wrong"));
    expect(genericShown).toContain("Error: Something went wrong");
    expect(genericShown).toContain("If this problem persists, please contact support.");
    expect(genericShown).toMatch(/Need help\? Click here for support/i);
    expect(genericShown).not.toContain("Configuration Error:");
    expect(genericShown).not.toContain("backend is temporarily down");
    expect(genericShown).not.toContain(CHATBOT_UNAVAILABLE_USER_MESSAGE);
  });
});
