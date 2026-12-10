import { v4 as uuidv4 } from "uuid";
import { fetchWithAuth } from "@/utils/client/tokenManager";

export type BrowserTtfbReport = {
  requestId: string | null;
  clientRequestId: string;
  browserTtfbMs: number;
};

export type BrowserTtfbSession = {
  clientRequestId: string;
  noteRequestId: (id: string | undefined | null) => void;
  noteFirstToken: () => void;
  noteSseData: (data: { requestId?: string; token?: string }) => void;
  hasReported: () => boolean;
};

function defaultNow(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

export function measureBrowserTtfbMs(startedAt: number, firstTokenAt: number): number {
  const delta = firstTokenAt - startedAt;
  if (!Number.isFinite(delta) || delta < 0) {
    return 0;
  }
  return Math.round(delta);
}

export function buildBrowserTtfbReport(params: {
  requestId?: string | null;
  clientRequestId: string;
  browserTtfbMs: number;
}): BrowserTtfbReport {
  return {
    requestId: params.requestId || null,
    clientRequestId: params.clientRequestId,
    browserTtfbMs: params.browserTtfbMs,
  };
}

/**
 * Fire-and-forget browser TTFB POST. Must not block the UI or send question text.
 */
export function reportBrowserTtfb(
  payload: BrowserTtfbReport,
  post: (url: string, init: RequestInit) => Promise<unknown> = fetchWithAuth
): void {
  const body = buildBrowserTtfbReport(payload);
  void post("/api/chat/metrics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => undefined);
}

export function createBrowserTtfbSession(options?: {
  now?: () => number;
  createId?: () => string;
  report?: (payload: BrowserTtfbReport) => void;
}): BrowserTtfbSession {
  const now = options?.now ?? defaultNow;
  const clientRequestId = options?.createId?.() ?? uuidv4();
  const startedAt = now();
  let requestId: string | null = null;
  let reported = false;
  const report = options?.report ?? reportBrowserTtfb;

  const noteRequestId = (id: string | undefined | null) => {
    if (typeof id === "string" && id.trim()) {
      requestId = id.trim();
    }
  };

  const noteFirstToken = () => {
    if (reported) {
      return;
    }
    reported = true;
    report(
      buildBrowserTtfbReport({
        requestId,
        clientRequestId,
        browserTtfbMs: measureBrowserTtfbMs(startedAt, now()),
      })
    );
  };

  return {
    clientRequestId,
    noteRequestId,
    noteFirstToken,
    noteSseData(data: { requestId?: string; token?: string }) {
      noteRequestId(data.requestId);
      if (data.token) {
        noteFirstToken();
      }
    },
    hasReported: () => reported,
  };
}
