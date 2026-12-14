/** @jest-environment node */
import fs from "fs";
import path from "path";
import vm from "vm";

const SCRIPT_PATH = path.resolve(
  __dirname,
  "../../../wordpress/plugins/ananda-ai-chatbot/assets/js/chatbot-auth.js"
);

type ChatbotAuthTesting = {
  isRetryableNetworkError: (error: unknown) => boolean;
  isPostRetryAllowed: (method: string | undefined, idempotencyKey: unknown) => boolean;
  retryOnNetworkError: <T>(fn: () => Promise<T>, maxRetries?: number, baseDelay?: number) => Promise<T>;
  buildChatTokenUrl: (ajaxUrl: string, nonce: string) => string;
  buildChatNonceUrl: (ajaxUrl: string) => string;
};

type ChatbotAuthContext = {
  window: {
    location: { search: string };
    aichatbotAuth: {
      getToken: () => Promise<string>;
      fetchWithAuth: (url: string, options?: Record<string, unknown>) => Promise<Response>;
      getVisitorUuid?: () => string | null;
      __testing__: ChatbotAuthTesting;
    };
  };
  fetch: jest.Mock;
  console: {
    error: jest.Mock;
    log: jest.Mock;
    warn: jest.Mock;
  };
  aichatbotData: { ajaxUrl: string; nonce?: string };
  document?: { body: { appendChild: jest.Mock } };
  localStorage: {
    getItem: jest.Mock;
    setItem: jest.Mock;
  };
};

function loadChatbotAuth(): ChatbotAuthContext {
  const code = fs.readFileSync(SCRIPT_PATH, "utf8");
  const fetch = jest.fn();
  const storage = new Map<string, string>();
  const context: ChatbotAuthContext & {
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
    Promise: PromiseConstructor;
    atob: (value: string) => string;
  } = {
    window: {
      location: { search: "" },
    } as ChatbotAuthContext["window"],
    fetch,
    console: {
      error: jest.fn(),
      log: jest.fn(),
      warn: jest.fn(),
    },
    aichatbotData: { ajaxUrl: "https://example.com/wp-admin/admin-ajax.php", nonce: "test-nonce-abc" },
    document: { body: { appendChild: jest.fn() } },
    localStorage: {
      getItem: jest.fn((key: string) => storage.get(key) ?? null),
      setItem: jest.fn((key: string, value: string) => {
        storage.set(key, value);
      }),
    },
    setTimeout,
    clearTimeout,
    Promise,
    atob: (value: string) => Buffer.from(value, "base64url").toString("utf8"),
  };

  vm.createContext(context as unknown as vm.Context);
  vm.runInContext(code, context as unknown as vm.Context);
  return context;
}

function mockTokenFailure(
  fetch: jest.Mock,
  options: { contentType: string; body: string; status?: number }
) {
  fetch.mockResolvedValueOnce({
    ok: false,
    status: options.status ?? 403,
    headers: {
      get: (name: string) => (name.toLowerCase() === "content-type" ? options.contentType : null),
    },
    text: async () => options.body,
  });
}

function tokenFailureLog(consoleError: jest.Mock): unknown[] | undefined {
  return consoleError.mock.calls.find(
    (call) => typeof call[0] === "string" && call[0].includes("WordPress token request failed")
  );
}

function mockValidTokenFetch(fetch: jest.Mock) {
  const exp = Math.floor(Date.now() / 1000) + 900;
  const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
  const token = `header.${payload}.signature`;

  fetch.mockResolvedValueOnce({
    ok: true,
    text: async () =>
      JSON.stringify({
        success: true,
        data: { token },
      }),
  });
}

function invalidNonceBody(): string {
  return JSON.stringify({
    success: false,
    data: {
      code: "invalid_nonce",
      message: "Invalid security token. Please reload the page.",
    },
  });
}

function mockFreshNonceFetch(fetch: jest.Mock, nonce = "fresh-nonce-xyz") {
  fetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null),
    },
    text: async () => JSON.stringify({ success: true, data: { nonce } }),
  });
}

describe("chatbot-auth.js", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("detects retryable browser network errors narrowly", () => {
    const { window } = loadChatbotAuth();
    const { isRetryableNetworkError } = window.aichatbotAuth.__testing__;

    expect(isRetryableNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableNetworkError(Object.assign(new TypeError("x"), { name: "AbortError" }))).toBe(false);
    expect(isRetryableNetworkError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isRetryableNetworkError(new Error("NetworkError when attempting to fetch resource."))).toBe(true);
  });

  it("allows POST retries only when an idempotency key is provided", () => {
    const { window } = loadChatbotAuth();
    const { isPostRetryAllowed } = window.aichatbotAuth.__testing__;

    expect(isPostRetryAllowed("GET")).toBe(true);
    expect(isPostRetryAllowed("POST")).toBe(false);
    expect(isPostRetryAllowed("POST", "423e4567-e89b-42d3-a456-426614174000")).toBe(true);
  });

  it("retries chat POST requests when idempotencyKey is supplied", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);

    context.fetch
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ ok: true, status: 200 });

    const promise = context.window.aichatbotAuth.fetchWithAuth("https://vivek.ananda.org/api/chat/v1", {
      method: "POST",
      idempotencyKey: "423e4567-e89b-42d3-a456-426614174000",
      body: JSON.stringify({ clientRequestId: "423e4567-e89b-42d3-a456-426614174000" }),
    });

    await jest.runAllTimersAsync();
    const response = await promise;

    expect(response.ok).toBe(true);
    expect(context.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not retry POST requests without an idempotency key", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);
    context.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(
      context.window.aichatbotAuth.fetchWithAuth("https://vivek.ananda.org/api/vote", {
        method: "POST",
        body: JSON.stringify({ docId: "abc", vote: 1 }),
      })
    ).rejects.toThrow("Failed to fetch");

    expect(context.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not retry AbortError", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);

    const abortError = new TypeError("The user aborted a request.");
    abortError.name = "AbortError";

    context.fetch.mockRejectedValueOnce(abortError);

    await expect(
      context.window.aichatbotAuth.fetchWithAuth("https://vivek.ananda.org/api/chat/v1", {
        method: "POST",
        idempotencyKey: "423e4567-e89b-42d3-a456-426614174000",
      })
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(context.fetch).toHaveBeenCalledTimes(2);
  });

  it("builds the token URL with the WordPress nonce", () => {
    const { window } = loadChatbotAuth();
    const url = window.aichatbotAuth.__testing__.buildChatTokenUrl(
      "https://example.com/wp-admin/admin-ajax.php",
      "nonce-value"
    );

    expect(url).toBe(
      "https://example.com/wp-admin/admin-ajax.php?action=aichatbot_get_token&nonce=nonce-value"
    );
  });

  it("sends the localized nonce on the chat token request", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);
    context.fetch.mockResolvedValueOnce({ ok: true, status: 200 });

    await context.window.aichatbotAuth.fetchWithAuth("https://vivek.ananda.org/api/chat/v1");

    const tokenRequestUrl = String(context.fetch.mock.calls[0][0]);
    expect(tokenRequestUrl).toContain("action=aichatbot_get_token");
    expect(tokenRequestUrl).toContain("nonce=test-nonce-abc");
  });

  it("rejects a token fetch when the WordPress nonce is missing", async () => {
    const context = loadChatbotAuth();
    context.aichatbotData.nonce = "";

    await expect(context.window.aichatbotAuth.getToken()).rejects.toThrow(
      "Configuration error: Missing WordPress nonce"
    );
    expect(context.fetch).not.toHaveBeenCalled();
  });

  it("sends aichatbotData.nonce on the first token request", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);

    await context.window.aichatbotAuth.getToken();

    expect(context.fetch).toHaveBeenCalledTimes(1);
    const tokenRequest = context.fetch.mock.calls[0];
    expect(String(tokenRequest[0])).toContain("nonce=test-nonce-abc");
    expect(tokenRequest[1]).toEqual(expect.objectContaining({ credentials: "same-origin" }));
  });

  it("refreshes a stale page nonce once and retries the token call", async () => {
    const context = loadChatbotAuth();
    const staleBody = invalidNonceBody();
    mockTokenFailure(context.fetch, {
      contentType: "application/json; charset=UTF-8",
      body: staleBody,
    });
    mockFreshNonceFetch(context.fetch, "fresh-nonce-xyz");
    mockValidTokenFetch(context.fetch);

    const token = await context.window.aichatbotAuth.getToken();

    expect(token.split(".").length).toBe(3);
    expect(context.fetch).toHaveBeenCalledTimes(3);
    expect(String(context.fetch.mock.calls[0][0])).toContain("action=aichatbot_get_token");
    expect(String(context.fetch.mock.calls[0][0])).toContain("nonce=test-nonce-abc");
    expect(String(context.fetch.mock.calls[1][0])).toContain("action=aichatbot_get_chat_nonce");
    expect(String(context.fetch.mock.calls[1][0])).not.toContain("nonce=");
    expect(context.fetch.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        cache: "no-store",
        credentials: "same-origin",
      })
    );
    expect(String(context.fetch.mock.calls[2][0])).toContain("nonce=fresh-nonce-xyz");
    expect(context.aichatbotData.nonce).toBe("fresh-nonce-xyz");
  });

  it("does not loop when the fresh nonce is also invalid", async () => {
    const context = loadChatbotAuth();
    mockTokenFailure(context.fetch, {
      contentType: "application/json; charset=UTF-8",
      body: invalidNonceBody(),
    });
    mockFreshNonceFetch(context.fetch, "fresh-nonce-xyz");
    mockTokenFailure(context.fetch, {
      contentType: "application/json; charset=UTF-8",
      body: invalidNonceBody(),
    });

    await expect(context.window.aichatbotAuth.getToken()).rejects.toThrow(
      "Invalid security token. Please reload the page to continue."
    );

    expect(context.fetch).toHaveBeenCalledTimes(3);
    expect(
      context.fetch.mock.calls.filter((call) => String(call[0]).includes("aichatbot_get_chat_nonce"))
    ).toHaveLength(1);
  });

  it("shows Invalid security token for WordPress JSON invalid_nonce and logs the body start", async () => {
    const context = loadChatbotAuth();
    const body = invalidNonceBody();
    mockTokenFailure(context.fetch, {
      contentType: "application/json; charset=UTF-8",
      body,
    });
    mockTokenFailure(context.fetch, {
      contentType: "application/json; charset=UTF-8",
      body: JSON.stringify({ success: false, data: { code: "missing" } }),
    });

    await expect(context.window.aichatbotAuth.getToken()).rejects.toThrow(
      "Invalid security token. Please reload the page to continue."
    );

    const log = tokenFailureLog(context.console.error);
    expect(log).toBeDefined();
    expect(log?.[1]).toEqual(
      expect.objectContaining({
        status: 403,
        contentType: "application/json; charset=UTF-8",
        bodyPreview: body.slice(0, 200),
      })
    );
    expect(JSON.stringify(log)).not.toContain("test-nonce-abc");
    expect(context.fetch).toHaveBeenCalledTimes(2);
    expect(String(context.fetch.mock.calls[1][0])).toContain("action=aichatbot_get_chat_nonce");
  });

  it("does not show security token for an HTML 403 and logs status and content type", async () => {
    const context = loadChatbotAuth();
    const body = `<!DOCTYPE html><html><head><title>Attention Required</title></head><body>${"x".repeat(250)}</body></html>`;
    mockTokenFailure(context.fetch, {
      contentType: "text/html; charset=UTF-8",
      body,
    });

    let htmlError: Error | undefined;
    try {
      await context.window.aichatbotAuth.getToken();
    } catch (error) {
      htmlError = error as Error;
    }
    expect(htmlError).toBeDefined();
    expect(htmlError?.name).toBe("ChatbotTokenEndpointBlockedError");
    expect((htmlError as Error & { code?: string }).code).toBe("token_endpoint_blocked");
    expect(htmlError?.message).toBe("The chatbot is temporarily unavailable. Please try again later.");
    expect(htmlError?.message).not.toMatch(/could not reach WordPress/i);
    expect(htmlError?.message).not.toMatch(/security token/i);

    const log = tokenFailureLog(context.console.error);
    expect(log).toBeDefined();
    expect(log?.[1]).toEqual(
      expect.objectContaining({
        status: 403,
        contentType: "text/html; charset=UTF-8",
        bodyPreview: body.slice(0, 200),
      })
    );
    expect((log?.[1] as { bodyPreview: string }).bodyPreview).toHaveLength(200);
    expect(JSON.stringify(log)).not.toContain("test-nonce-abc");
  });

  it("does not show security token for a 403 without an invalid nonce code", async () => {
    const context = loadChatbotAuth();
    mockTokenFailure(context.fetch, {
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        data: { code: "rate_limited", message: "Too many requests" },
      }),
    });

    let jsonError: Error | undefined;
    try {
      await context.window.aichatbotAuth.getToken();
    } catch (error) {
      jsonError = error as Error;
    }
    expect(jsonError).toBeDefined();
    expect(jsonError?.message).not.toMatch(/security token/i);
    expect(tokenFailureLog(context.console.error)).toBeDefined();
    expect(context.fetch).toHaveBeenCalledTimes(1);
  });

  it("sends credentials include on backend chat fetches", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);
    context.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
    });

    await context.window.aichatbotAuth.fetchWithAuth("https://vivek.example.com/api/chat/v1");

    expect(context.fetch.mock.calls[1][1]).toEqual(expect.objectContaining({ credentials: "include" }));
  });

  it("stores a signed visitor token from the response and sends it back", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);
    const issuedToken = "623e4567-e89b-42d3-a456-426614174000--" + "b".repeat(64);
    context.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => (name.toLowerCase() === "x-visitor-token" ? issuedToken : null),
      },
    });

    await context.window.aichatbotAuth.fetchWithAuth("https://vivek.example.com/api/chat/v1");

    expect(context.window.aichatbotAuth.getVisitorUuid?.()).toBe("623e4567-e89b-42d3-a456-426614174000");
    expect(context.localStorage.setItem).toHaveBeenCalledWith("aichatbotVisitorToken", issuedToken);

    context.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
    });

    await context.window.aichatbotAuth.fetchWithAuth("https://vivek.example.com/api/chat/v1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    const chatCall = context.fetch.mock.calls.find(
      (call) => String(call[0]).includes("/api/chat/v1") && call[1]?.headers?.["X-Visitor-Token"]
    );
    expect(chatCall).toBeDefined();
    expect(chatCall?.[1].headers["X-Visitor-Token"]).toBe(issuedToken);
  });

  it("stores a signed visitor token from an error response", async () => {
    const context = loadChatbotAuth();
    mockValidTokenFetch(context.fetch);
    const cookieToken = "523e4567-e89b-42d3-a456-426614174000--" + "c".repeat(64);
    context.fetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      headers: {
        get: (name: string) => (name.toLowerCase() === "x-visitor-token" ? cookieToken : null),
      },
    });

    await context.window.aichatbotAuth.fetchWithAuth("https://vivek.example.com/api/chat/v1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    expect(context.window.aichatbotAuth.getVisitorUuid?.()).toBe("523e4567-e89b-42d3-a456-426614174000");
    expect(context.localStorage.setItem).toHaveBeenCalledWith("aichatbotVisitorToken", cookieToken);
  });
});
