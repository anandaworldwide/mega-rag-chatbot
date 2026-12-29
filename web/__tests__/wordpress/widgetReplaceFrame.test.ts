/**
 * @jest-environment jsdom
 *
 * Probe: when the server sends a replace frame
 * `{ status: "retrieving_more_sources", token: B }` after token text A,
 * the visible answer must equal B only.
 *
 * Loads the current WordPress widget script unchanged.
 * Does not call preview or production hosts.
 */
import fs from "fs";
import path from "path";

const CHATBOT_JS = path.resolve(__dirname, "../../../wordpress/plugins/ananda-ai-chatbot/assets/js/chatbot.js");
const INDEX_TSX = path.resolve(__dirname, "../../src/pages/index.tsx");

const ALPHA = "Alpha answer.";
const ALPHA_NARRATION = "Alpha narration.";
const BETA = "Beta answer.";
const PROBE_INPUT = "Probe text.";

type StreamFrame = {
  token?: string;
  status?: "retrieving_more_sources";
  done?: boolean;
  error?: string;
  sourceDocs?: Array<{ pageContent: string; metadata: { title: string; source: string } }>;
};

const STATUS_TEXT = "Gathering additional sources...";

const REPLACE_STREAM: StreamFrame[] = [
  { token: "Alpha " },
  { token: "answer." },
  { status: "retrieving_more_sources", token: BETA },
  { done: true },
];

const NORMAL_STREAM: StreamFrame[] = [{ token: "Alpha " }, { token: "answer." }, { done: true }];

const STATUS_WITHOUT_TOKEN_STREAM: StreamFrame[] = [
  { token: "Alpha " },
  { token: "answer." },
  { status: "retrieving_more_sources" },
  { done: true },
];

const NARRATION_THEN_STATUS_THEN_BETA: StreamFrame[] = [
  { token: ALPHA_NARRATION },
  { status: "retrieving_more_sources" },
  { token: BETA },
  { done: true },
];

function widgetMarkup(): string {
  return `
    <div id="aichatbot-bubble">
      <span class="aichatbot-tooltip">Click to chat</span>
    </div>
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

function encodeSse(frames: StreamFrame[]): Uint8Array {
  const text = frames.map((frame) => `data: ${JSON.stringify(frame)}\n`).join("");
  return new TextEncoder().encode(text);
}

function mockSseResponse(frames: StreamFrame[]) {
  const chunk = encodeSse(frames);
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

function lastBotAnswerText(): string {
  const contents = document.querySelectorAll(".aichatbot-bot-message .aichatbot-message-content");
  const last = contents[contents.length - 1];
  return (last?.textContent ?? "").trim();
}

function statusLabelText(): string {
  const label = document.querySelector(".aichatbot-status-text");
  return (label?.textContent ?? "").trim();
}

function typingIndicatorPresent(): boolean {
  return document.querySelector(".aichatbot-typing") !== null;
}

function createQueuedSse(): {
  push: (frames: StreamFrame[]) => void;
  close: () => void;
  mockResponse: ReturnType<typeof mockSseResponse>;
} {
  const pendingReads: Array<(result: { done: boolean; value?: Uint8Array }) => void> = [];
  const chunks: Array<Uint8Array | "close"> = [];

  function flush() {
    while (pendingReads.length > 0 && chunks.length > 0) {
      const resolve = pendingReads.shift()!;
      const next = chunks.shift()!;
      if (next === "close") {
        resolve({ done: true, value: undefined });
      } else {
        resolve({ done: false, value: next });
      }
    }
  }

  return {
    push(frames) {
      chunks.push(encodeSse(frames));
      flush();
    },
    close() {
      chunks.push("close");
      flush();
    },
    mockResponse: {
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
              if (chunks.length > 0) {
                const next = chunks.shift()!;
                if (next === "close") {
                  return { done: true, value: undefined };
                }
                return { done: false, value: next };
              }
              return new Promise((resolve) => {
                pendingReads.push(resolve);
              });
            },
          };
        },
      },
    },
  };
}

async function bootWidget(fetchWithAuthImpl: () => Promise<unknown>): Promise<HTMLButtonElement> {
  skipLongTimers();
  document.body.innerHTML = widgetMarkup();
  sessionStorage.clear();
  localStorage.clear();

  const getToken = jest.fn(async () => "test-jwt");
  const fetchWithAuth = jest.fn(fetchWithAuthImpl);
  const data = {
    ajaxUrl: "https://example.com/wp-admin/admin-ajax.php",
    nonce: "test-nonce",
    vercelUrl: "https://example.test",
    enableIntercom: "0",
    retrievingMoreSourcesStatusText: STATUS_TEXT,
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
  global.fetch = jest.fn() as unknown as typeof fetch;

  window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));

  const input = document.getElementById("aichatbot-input") as HTMLTextAreaElement;
  const sendButton = document.getElementById("aichatbot-send") as HTMLButtonElement;
  input.value = PROBE_INPUT;
  sendButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  return sendButton;
}

/**
 * Mirrors web/src/pages/index.tsx handleStreamingResponse:
 * status retrieving_more_sources clears the buffer, then token appends.
 */
function applyWebClientStreamFrames(frames: StreamFrame[]): string {
  let accumulated = "";
  for (const data of frames) {
    if (data.status === "retrieving_more_sources") {
      accumulated = "";
    }
    if (data.token) {
      accumulated += data.token;
    }
  }
  return accumulated;
}

async function renderWidgetFromStream(frames: StreamFrame[], waitForVisibleText: boolean): Promise<string> {
  skipLongTimers();
  document.body.innerHTML = widgetMarkup();
  sessionStorage.clear();
  localStorage.clear();

  const getToken = jest.fn(async () => "test-jwt");
  const fetchWithAuth = jest.fn(async () => mockSseResponse(frames));
  const data = {
    ajaxUrl: "https://example.com/wp-admin/admin-ajax.php",
    nonce: "test-nonce",
    vercelUrl: "https://example.test",
    enableIntercom: "0",
    retrievingMoreSourcesStatusText: STATUS_TEXT,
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
  global.fetch = jest.fn() as unknown as typeof fetch;

  window.eval(fs.readFileSync(CHATBOT_JS, "utf8"));

  const input = document.getElementById("aichatbot-input") as HTMLTextAreaElement;
  const sendButton = document.getElementById("aichatbot-send") as HTMLButtonElement;
  input.value = PROBE_INPUT;
  sendButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  await waitUntil(() => {
    const typingGone = document.querySelector(".aichatbot-typing") === null;
    const sendVisible = sendButton.style.display !== "none";
    const hasText = lastBotAnswerText().length > 0;
    if (fetchWithAuth.mock.calls.length === 0 || !typingGone) {
      return false;
    }
    return waitForVisibleText ? hasText : sendVisible;
  }, "widget stream did not finish");

  return lastBotAnswerText();
}

describe("replace frame: retrieving_more_sources plus token", () => {
  const nativeFetch = global.fetch;

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = nativeFetch;
    document.body.innerHTML = "";
  });

  it("WordPress widget rendered answer equals Beta answer. only", async () => {
    const renderedText = await renderWidgetFromStream(REPLACE_STREAM, true);
    expect(renderedText).toBe(BETA);
    expect(renderedText).not.toContain(ALPHA);
  });

  it("web client harness rendered answer equals Beta answer. only", () => {
    const source = fs.readFileSync(INDEX_TSX, "utf8");
    const handlerStart = source.indexOf("const handleStreamingResponse");
    const statusPos = source.indexOf('if (data.status === "retrieving_more_sources")', handlerStart);
    const resetPos = source.indexOf('accumulatedResponseRef.current = ""', statusPos);
    const tokenPos = source.indexOf("if (data.token)", statusPos);

    expect(handlerStart).toBeGreaterThan(-1);
    expect(statusPos).toBeGreaterThan(handlerStart);
    expect(resetPos).toBeGreaterThan(statusPos);
    expect(tokenPos).toBeGreaterThan(resetPos);

    const renderedText = applyWebClientStreamFrames(REPLACE_STREAM);
    expect(renderedText).toBe(BETA);
    expect(renderedText).not.toContain(ALPHA);
  });

  it("normal stream with no status frame keeps concatenated tokens", async () => {
    const renderedText = await renderWidgetFromStream(NORMAL_STREAM, true);
    expect(renderedText).toBe(ALPHA);
    expect(applyWebClientStreamFrames(NORMAL_STREAM)).toBe(ALPHA);
  });

  it("status frame with no token clears old text and does not append undefined", async () => {
    const renderedText = await renderWidgetFromStream(STATUS_WITHOUT_TOKEN_STREAM, false);
    expect(renderedText).toBe("");
    expect(renderedText).not.toContain("undefined");
    expect(renderedText).not.toContain(ALPHA);
    expect(applyWebClientStreamFrames(STATUS_WITHOUT_TOKEN_STREAM)).toBe("");
    expect(applyWebClientStreamFrames(STATUS_WITHOUT_TOKEN_STREAM)).not.toContain("undefined");
  });

  it("status frame with no token then Beta keeps Beta only in widget text and history", async () => {
    const renderedText = await renderWidgetFromStream(NARRATION_THEN_STATUS_THEN_BETA, true);
    expect(renderedText).toBe(BETA);

    const rawHistory = sessionStorage.getItem("aichatbot_history");
    expect(rawHistory).toEqual(expect.any(String));
    const history = JSON.parse(rawHistory as string) as Array<{ botMessage: string }>;
    expect(history).toHaveLength(1);
    expect(history[0].botMessage).toBe(BETA);
    expect(JSON.stringify(history)).not.toContain(ALPHA_NARRATION);
  });

  it("status event shows gathering text with dots then tokens replace it", async () => {
    const queued = createQueuedSse();
    await bootWidget(async () => queued.mockResponse);

    queued.push([{ token: ALPHA_NARRATION }]);
    await waitUntil(() => lastBotAnswerText() === ALPHA_NARRATION, "narration did not render");

    queued.push([{ status: "retrieving_more_sources" }]);
    await waitUntil(() => statusLabelText() === STATUS_TEXT, "status text did not render");
    expect(document.querySelector(".aichatbot-typing .typing-dots")).not.toBeNull();
    expect(typingIndicatorPresent()).toBe(true);
    expect(lastBotAnswerText()).toBe("");

    queued.push([{ sourceDocs: [{ pageContent: "later source", metadata: { title: "S", source: "http://127.0.0.1/s" } }] }]);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(statusLabelText()).toBe(STATUS_TEXT);
    expect(document.querySelector(".aichatbot-typing .typing-dots")).not.toBeNull();

    queued.push([{ token: BETA }, { done: true }]);
    queued.close();
    await waitUntil(() => lastBotAnswerText() === BETA, "beta token did not replace status");
    expect(statusLabelText()).toBe("");
    expect(typingIndicatorPresent()).toBe(false);
    expect(lastBotAnswerText()).not.toContain(STATUS_TEXT);
  });

  it("error after status removes the gathering text", async () => {
    const queued = createQueuedSse();
    await bootWidget(async () => queued.mockResponse);

    queued.push([{ status: "retrieving_more_sources" }]);
    await waitUntil(() => statusLabelText() === STATUS_TEXT, "status text did not render");

    queued.push([{ error: "stream failed" }]);
    queued.close();
    await waitUntil(() => statusLabelText() === "", "status text stayed after error");
    expect(document.querySelector(".aichatbot-error-message")).not.toBeNull();
  });

  it("stream with no status event never shows gathering text", async () => {
    const renderedText = await renderWidgetFromStream(NORMAL_STREAM, true);
    expect(renderedText).toBe(ALPHA);
    expect(statusLabelText()).toBe("");
    expect(document.querySelector(".aichatbot-status-text")).toBeNull();
  });
});
