/**
 * @jest-environment jsdom
 *
 * Widget GET /api/siteFlags must settle fast. Chat POSTs still run after a
 * stall, a non-200 reply, or a network error.
 */
import fs from "fs";
import path from "path";

const PLUGIN_DIR = fs
  .readdirSync(path.resolve(__dirname, "../../../wordpress/plugins"))
  .map((name) => path.resolve(__dirname, "../../../wordpress/plugins", name))
  .find((dir) => fs.existsSync(path.join(dir, "assets/js/chatbot.js")));
if (!PLUGIN_DIR) {
  throw new Error("WordPress chatbot.js not found");
}
const CHATBOT_JS = path.join(PLUGIN_DIR, "assets/js/chatbot.js");

const SITE_FLAGS_FETCH_TIMEOUT_MS = 2500;

type ChatFetchInit = {
  body?: string;
};

function widgetMarkup(): string {
  return `
    <div id="aichatbot-bubble"></div>
    <div id="aichatbot-window" style="display:none;">
      <div id="aichatbot-header">
        <h3>Chat</h3>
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

function parseChatBody(fetchWithAuth: jest.Mock): Record<string, unknown> {
  const chatCall = fetchWithAuth.mock.calls.find((call) => String(call[0]).includes("/api/chat/v1"));
  expect(chatCall).toBeDefined();
  const init = (chatCall?.[1] ?? {}) as ChatFetchInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

function installWidget(fetchWithAuth: jest.Mock) {
  document.body.innerHTML = widgetMarkup();
  sessionStorage.clear();
  localStorage.clear();

  const getToken = jest.fn(async () => "test-jwt");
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
}

function sendWidgetQuestion() {
  const input = document.getElementById("aichatbot-input") as HTMLTextAreaElement;
  const sendButton = document.getElementById("aichatbot-send") as HTMLButtonElement;
  input.value = "What is the first step?";
  sendButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

describe("WordPress widget loadSiteFlags runtime", () => {
  const nativeFetch = global.fetch;

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    global.fetch = nativeFetch;
    document.body.innerHTML = "";
  });

  test("success with enableFollowUpStreaming true sends streamFollowUp true", async () => {
    skipLongTimers();
    const fetchWithAuth = jest.fn(async () => mockSseResponse({ token: "Hello", done: true }));
    installWidget(fetchWithAuth);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/siteFlags")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ enableFollowUpStreaming: true }),
        } as unknown as Response;
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
    sendWidgetQuestion();

    await waitUntil(() => fetchWithAuth.mock.calls.length > 0, "chat POST did not run after siteFlags success");
    expect(parseChatBody(fetchWithAuth).streamFollowUp).toBe(true);
  });

  test("non-200 siteFlags reply omits streamFollowUp and still sends chat POST", async () => {
    skipLongTimers();
    const fetchWithAuth = jest.fn(async () => mockSseResponse({ token: "Hello", done: true }));
    installWidget(fetchWithAuth);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/siteFlags")) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: "Failed to load site configuration" }),
        } as unknown as Response;
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
    sendWidgetQuestion();

    await waitUntil(() => fetchWithAuth.mock.calls.length > 0, "chat POST did not run after siteFlags non-200");
    expect(parseChatBody(fetchWithAuth).streamFollowUp).toBeUndefined();
  });

  test("siteFlags network error omits streamFollowUp and still sends chat POST", async () => {
    skipLongTimers();
    const fetchWithAuth = jest.fn(async () => mockSseResponse({ token: "Hello", done: true }));
    installWidget(fetchWithAuth);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/siteFlags")) {
        throw new Error("Failed to fetch");
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
    sendWidgetQuestion();

    await waitUntil(
      () => fetchWithAuth.mock.calls.length > 0,
      "chat POST did not run after siteFlags network error"
    );
    expect(parseChatBody(fetchWithAuth).streamFollowUp).toBeUndefined();
  });

  test("stalled siteFlags fetch times out, omits streamFollowUp, and still sends chat POST", async () => {
    jest.useFakeTimers();
    const fetchWithAuth = jest.fn(async () => mockSseResponse({ token: "Hello", done: true }));
    installWidget(fetchWithAuth);

    let siteFlagsSignal: AbortSignal | undefined;
    global.fetch = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      siteFlagsSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          return;
        }
        const onAbort = () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort);
      });
    }) as unknown as typeof fetch;

    window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));
    sendWidgetQuestion();

    const flagsCall = (global.fetch as unknown as jest.Mock).mock.calls.find((call) =>
      String(call[0]).includes("/api/siteFlags")
    );
    expect(flagsCall).toBeDefined();
    expect(flagsCall?.[1]?.signal).toBeDefined();

    await jest.advanceTimersByTimeAsync(SITE_FLAGS_FETCH_TIMEOUT_MS);

    for (let i = 0; i < 20 && fetchWithAuth.mock.calls.length === 0; i += 1) {
      await Promise.resolve();
    }

    expect(siteFlagsSignal?.aborted).toBe(true);
    expect(fetchWithAuth.mock.calls.length).toBeGreaterThan(0);
    expect(parseChatBody(fetchWithAuth).streamFollowUp).toBeUndefined();
  });
});
