import React from "react";
import { render, screen, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AudioPlayer } from "@/components/AudioPlayer";
import { clearAudioUrlFetchGuard } from "@/utils/client/audioUrlFetchGuard";
import { fetchWithAuth, initializeTokenManager } from "@/utils/client/tokenManager";
import { logEvent } from "@/utils/client/analytics";

jest.mock("@/hooks/useAudioPlayer", () => ({
  useAudioPlayer: () => ({
    audioRef: { current: document.createElement("audio") },
    isPlaying: false,
    currentTime: 0,
    duration: 60,
    togglePlayPause: jest.fn(),
    setAudioTime: jest.fn(),
    error: null,
    isSeeking: false,
  }),
}));

jest.mock("@/contexts/AudioContext", () => ({
  useAudioContext: () => ({
    currentlyPlayingId: null,
    setCurrentlyPlayingId: jest.fn(),
  }),
}));

jest.mock("@/utils/client/analytics", () => ({
  logEvent: jest.fn(),
}));

jest.mock("@/utils/client/uuid", () => ({
  getOrCreateUUID: () => "00000000-0000-4000-8000-000000000001",
  getSignedVisitorToken: () => null,
  rememberSignedVisitorToken: jest.fn(),
  syncProfileUuid: jest.fn(),
  syncUuidFromSignedCookie: jest.fn(),
  VISITOR_TOKEN_HEADER: "X-Visitor-Token",
}));

function createJwtToken(expirationSeconds: number, email?: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = { exp: now + expirationSeconds, iat: now };
  if (email) {
    payload.email = email;
    payload.role = "user";
  }
  return `${btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${btoa(JSON.stringify(payload))}.sig`;
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => null },
    clone() {
      return jsonResponse(status, body);
    },
  } as unknown as Response;
}

describe("AudioPlayer auth identity via tokenManager", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    clearAudioUrlFetchGuard();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("refetches after identity change and ignores a stale in-flight result", async () => {
    let signedUrlCalls = 0;
    let resolveFirstSignedUrl: ((value: Response) => void) | undefined;
    const fetchMock = jest.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/web-token")) {
        const email = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/api/web-token")).length > 1
          ? "user@example.com"
          : undefined;
        return Promise.resolve(jsonResponse(200, { token: createJwtToken(900, email) }));
      }
      if (url.includes("/api/test")) {
        return Promise.resolve(jsonResponse(401, {}));
      }
      if (url.includes("/api/getAudioSignedUrl")) {
        signedUrlCalls += 1;
        if (signedUrlCalls === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstSignedUrl = resolve;
          });
        }
        return Promise.resolve(
          jsonResponse(200, {
            signedUrl: "https://secure.example/new.mp3",
            contentType: "audio",
            expiresIn: 14400,
          })
        );
      }
      return Promise.reject(new Error(`unexpected fetch ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await initializeTokenManager();

    await act(async () => {
      render(<AudioPlayer src="talk-a.mp3" startTime={0} audioId="audio_hash123_0" library="treasures" />);
    });
    expect(signedUrlCalls).toBe(1);

    await fetchWithAuth("/api/test");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(signedUrlCalls).toBe(2);

    await act(async () => {
      resolveFirstSignedUrl?.(
        jsonResponse(200, {
          signedUrl: "https://secure.example/old.mp3",
          contentType: "audio",
          expiresIn: 14400,
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const successCalls = jest.mocked(logEvent).mock.calls.filter((call) => call[0] === "audio_url_fetch_success");
    expect(successCalls).toEqual([["audio_url_fetch_success", "Engagement", "audio_hash123_0"]]);
    expect(JSON.stringify(successCalls)).not.toContain("old.mp3");
    expect(JSON.stringify(jest.mocked(logEvent).mock.calls)).not.toContain("talk-a.mp3");
    expect(screen.getByLabelText("Play audio")).not.toBeDisabled();
  });
});
