/**
 * Test-only chat mock. This flag is off by default.
 * Set E2E_MOCK_CHAT=1 to skip paid model and retrieval calls.
 * This flag does not run when VERCEL is set.
 */

import { StreamingResponseData } from "@/types/StreamingResponseData";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

export const E2E_MOCK_SOURCE_URL = "http://127.0.0.1/e2e-mock-source";
export const E2E_MOCK_SOURCE_TITLE = "E2E mock source";
export const E2E_MOCK_ANSWER_PREFIX = "This is a mock answer.";

export function isE2eMockChatEnabled(): boolean {
  if (process.env.E2E_MOCK_CHAT !== "1") {
    return false;
  }
  if (process.env.VERCEL) {
    return false;
  }
  return true;
}

export function e2eMockIncludesSources(): boolean {
  return process.env.E2E_MOCK_CHAT_SOURCES !== "0";
}

export function isE2eMockLoopbackOrigin(origin: string | null | undefined): boolean {
  if (!isE2eMockChatEnabled() || !origin) {
    return false;
  }
  try {
    const hostname = new URL(origin).hostname;
    return LOOPBACK_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

export function buildE2eMockSourceDocs(): Array<{
  pageContent: string;
  metadata: { title: string; source: string; type: string };
}> {
  return [
    {
      pageContent: "E2E mock passage. This is not library text.",
      metadata: {
        title: E2E_MOCK_SOURCE_TITLE,
        source: E2E_MOCK_SOURCE_URL,
        type: "text",
      },
    },
  ];
}

export function buildE2eMockAnswerText(includeSources = e2eMockIncludesSources()): string {
  if (!includeSources) {
    return `${E2E_MOCK_ANSWER_PREFIX} It does not use a paid model.`;
  }
  return `${E2E_MOCK_ANSWER_PREFIX} It does not use a paid model. See [${E2E_MOCK_SOURCE_TITLE}](${E2E_MOCK_SOURCE_URL}).`;
}

export async function streamE2eMockChat(
  sendData: (data: StreamingResponseData) => void,
  options?: { statusHoldMs?: number }
): Promise<void> {
  const includeSources = e2eMockIncludesSources();
  sendData({ status: "retrieving_more_sources" });
  const holdMs = options?.statusHoldMs ?? 2500;
  if (holdMs > 0) {
    await delay(holdMs);
  }
  sendData({ sourceDocs: includeSources ? buildE2eMockSourceDocs() : [] });
  const text = buildE2eMockAnswerText(includeSources);
  for (const chunk of splitIntoChunks(text, 24)) {
    sendData({ token: chunk });
    await delay(15);
  }
}

function splitIntoChunks(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks.length > 0 ? chunks : [text];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
