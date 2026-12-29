/** @jest-environment node */

import {
  buildE2eMockAnswerText,
  buildE2eMockSourceDocs,
  e2eMockIncludesSources,
  isE2eMockChatEnabled,
  isE2eMockLoopbackOrigin,
  streamE2eMockChat,
} from "@/utils/server/e2eMockChat";

describe("e2eMockChat", () => {
  const originalMockChat = process.env.E2E_MOCK_CHAT;
  const originalMockSources = process.env.E2E_MOCK_CHAT_SOURCES;
  const originalVercel = process.env.VERCEL;

  afterEach(() => {
    if (originalMockChat === undefined) {
      delete process.env.E2E_MOCK_CHAT;
    } else {
      process.env.E2E_MOCK_CHAT = originalMockChat;
    }
    if (originalMockSources === undefined) {
      delete process.env.E2E_MOCK_CHAT_SOURCES;
    } else {
      process.env.E2E_MOCK_CHAT_SOURCES = originalMockSources;
    }
    if (originalVercel === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = originalVercel;
    }
  });

  it("is off by default", () => {
    delete process.env.E2E_MOCK_CHAT;
    delete process.env.VERCEL;
    expect(isE2eMockChatEnabled()).toBe(false);
    expect(isE2eMockLoopbackOrigin("http://127.0.0.1:4173")).toBe(false);
  });

  it("turns on for local E2E_MOCK_CHAT=1", () => {
    process.env.E2E_MOCK_CHAT = "1";
    delete process.env.VERCEL;
    expect(isE2eMockChatEnabled()).toBe(true);
    expect(isE2eMockLoopbackOrigin("http://127.0.0.1:4173")).toBe(true);
    expect(isE2eMockLoopbackOrigin("http://localhost:4173")).toBe(true);
    expect(isE2eMockLoopbackOrigin("https://example.com")).toBe(false);
  });

  it("stays off on Vercel", () => {
    process.env.E2E_MOCK_CHAT = "1";
    process.env.VERCEL = "1";
    expect(isE2eMockChatEnabled()).toBe(false);
    expect(isE2eMockLoopbackOrigin("http://127.0.0.1:4173")).toBe(false);
  });

  it("streams tokens and one source by default", async () => {
    process.env.E2E_MOCK_CHAT = "1";
    delete process.env.E2E_MOCK_CHAT_SOURCES;
    delete process.env.VERCEL;
    expect(e2eMockIncludesSources()).toBe(true);
    expect(buildE2eMockSourceDocs()).toHaveLength(1);
    expect(buildE2eMockAnswerText()).toContain("http://127.0.0.1/e2e-mock-source");

    const events: Array<Record<string, unknown>> = [];
    await streamE2eMockChat((data) => {
      events.push(data as Record<string, unknown>);
    }, { statusHoldMs: 0 });

    expect(events[0]).toEqual({ status: "retrieving_more_sources" });
    const sourceEvent = events.find((event) => Array.isArray(event.sourceDocs));
    const statusIndex = events.findIndex((event) => event.status === "retrieving_more_sources");
    const sourceIndex = events.findIndex((event) => Array.isArray(event.sourceDocs));
    const firstTokenIndex = events.findIndex((event) => typeof event.token === "string");
    expect(statusIndex).toBe(0);
    expect(sourceIndex).toBeGreaterThan(statusIndex);
    expect(firstTokenIndex).toBeGreaterThan(sourceIndex);
    const tokenText = events
      .map((event) => (typeof event.token === "string" ? event.token : ""))
      .join("");
    expect(sourceEvent?.sourceDocs).toHaveLength(1);
    expect(tokenText).toContain("mock answer");
    expect(tokenText).toContain("http://127.0.0.1/e2e-mock-source");
  });

  it("omits sources when E2E_MOCK_CHAT_SOURCES=0", async () => {
    process.env.E2E_MOCK_CHAT = "1";
    process.env.E2E_MOCK_CHAT_SOURCES = "0";
    delete process.env.VERCEL;
    expect(e2eMockIncludesSources()).toBe(false);
    expect(buildE2eMockAnswerText(false)).not.toContain("http://127.0.0.1/e2e-mock-source");

    const events: Array<Record<string, unknown>> = [];
    await streamE2eMockChat((data) => {
      events.push(data as Record<string, unknown>);
    }, { statusHoldMs: 0 });

    expect(events[0]).toEqual({ status: "retrieving_more_sources" });
    const sourceEvent = events.find((event) => Array.isArray(event.sourceDocs));
    const tokenText = events
      .map((event) => (typeof event.token === "string" ? event.token : ""))
      .join("");
    expect(sourceEvent?.sourceDocs).toEqual([]);
    expect(tokenText).toContain("mock answer");
    expect(tokenText).not.toContain("http://127.0.0.1/e2e-mock-source");
  });
});
