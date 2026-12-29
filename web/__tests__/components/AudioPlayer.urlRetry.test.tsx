import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AudioPlayer } from "@/components/AudioPlayer";
import { clearAudioUrlCache } from "@/utils/client/getSecureAudioUrl";
import { clearAudioUrlFetchGuard } from "@/utils/client/audioUrlFetchGuard";
import { logEvent } from "@/utils/client/analytics";
import { Document } from "@langchain/core/documents";
import { DocMetadata } from "@/types/DocMetadata";

const mockTogglePlayPause = jest.fn();

jest.mock("@/hooks/useAudioPlayer", () => ({
  useAudioPlayer: () => ({
    audioRef: { current: document.createElement("audio") },
    isPlaying: false,
    currentTime: 0,
    duration: 60,
    togglePlayPause: mockTogglePlayPause,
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

jest.mock("@/utils/client/tokenManager", () => ({
  getToken: jest.fn().mockResolvedValue("valid-jwt-token"),
}));

jest.mock("@/utils/client/analytics", () => ({
  logEvent: jest.fn(),
}));

function mockFetchResponse(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: {
      get: (name: string) => {
        const match = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
        return match ? headers[match] : null;
      },
    },
  } as Response;
}

async function flushTicks(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(250);
    });
  }
}

async function flushMs(ms: number) {
  await flushTicks(Math.ceil(ms / 250) + 4);
}

function errorEventCalls() {
  return jest.mocked(logEvent).mock.calls.filter((call) => call[0] === "audio_url_fetch_error");
}

function renderPlayer(
  audioId = "audio-retry-1",
  extraProps: Partial<React.ComponentProps<typeof AudioPlayer>> = {}
) {
  return render(
    <AudioPlayer src="missing-talk.mp3" startTime={0} audioId={audioId} library="treasures" {...extraProps} />
  );
}

describe("AudioPlayer URL fetch retry", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    clearAudioUrlCache();
    clearAudioUrlFetchGuard();
    jest.useFakeTimers();
    mockTogglePlayPause.mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    clearAudioUrlFetchGuard();
  });

  it("does not retry after a 404", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(404, { message: "Audio file not found" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer();
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("alert")).toHaveTextContent(/Audio file not found/);
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(errorEventCalls()).toHaveLength(1);
    } finally {
      view.unmount();
    }
  });

  it("does not retry after a 401", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(401, { message: "Authentication required" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-no-retry-401");
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("does not retry after a 403", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(403, { message: "Access denied" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-no-retry-403");
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("shows a 429 error and does not fetch again before the retry delay", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(429, { error: "Too many requests" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer();
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Too many requests, wait a moment/)).toBeInTheDocument();
    } finally {
      view.unmount();
    }
  });

  it("sets the signed URL on success and plays after a play click", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      mockFetchResponse(200, {
        signedUrl: "https://secure.example/audio.mp3",
        contentType: "audio",
        expiresIn: 14400,
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer();
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const playButton = screen.getByLabelText("Play audio");
      expect(playButton).not.toBeDisabled();

      await act(async () => {
        fireEvent.click(playButton);
      });

      expect(mockTogglePlayPause).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Audio access error/)).not.toBeInTheDocument();
    } finally {
      view.unmount();
    }
  });

  it("does not fetch again when play is clicked during a 429 cool-down", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(429, { error: "Too many requests" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer();
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const playButton = screen.getByLabelText("Play audio");
      await act(async () => {
        fireEvent.click(playButton);
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("caps network fetches at one try plus two retries", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-cap-1");
    try {
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
    }
  });

  it("does not restart the fetch loop when the player remounts after a final failure", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const first = renderPlayer("audio-remount-1");
    await flushMs(4000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(errorEventCalls()).toHaveLength(1);
    first.unmount();

    const second = renderPlayer("audio-remount-1");
    try {
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(errorEventCalls()).toHaveLength(1);
      expect(screen.getByRole("alert")).toHaveTextContent(/Audio access error/);
    } finally {
      second.unmount();
    }
  });

  it.each([
    [401, { message: "Authentication required" }, "401"],
    [404, { message: "Audio file not found" }, "404"],
    [429, { error: "Too many requests" }, "429"],
    [403, { message: "Access denied" }, "other"],
  ] as const)("sends error_code %s as its own event parameter", async (status, body, errorCode) => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(status, body));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer(`audio-code-${status}`);
    try {
      await flushMs(status === 429 ? 25000 : 4000);
      expect(errorEventCalls()).toEqual([
        ["audio_url_fetch_error", "Error", `audio-code-${status}`, undefined, { error_code: errorCode }],
      ]);
    } finally {
      view.unmount();
    }
  });

  it("does not send an analytics event before the final failure", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-no-early-event");
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(errorEventCalls()).toHaveLength(0);

      await flushMs(600);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(errorEventCalls()).toHaveLength(0);

      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(errorEventCalls()).toHaveLength(1);
    } finally {
      view.unmount();
    }
  });

  it("delivers the final failure to every mounted player for the same key", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(401, { message: "Authentication required" }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = render(
      <>
        <AudioPlayer src="missing-talk.mp3" startTime={0} audioId="audio-shared-key" library="treasures" />
        <AudioPlayer src="missing-talk.mp3" startTime={10} audioId="audio-shared-key" library="treasures" />
      </>
    );
    try {
      await flushTicks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole("alert")).toHaveLength(2);
      expect(screen.getAllByRole("alert")[0]).toHaveTextContent(/Authentication required/);
      expect(screen.getAllByRole("alert")[1]).toHaveTextContent(/Authentication required/);
    } finally {
      view.unmount();
    }
  });

  it("sends error_code network for a TypeError fetch failure", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-code-network");
    try {
      await flushMs(4000);
      expect(errorEventCalls()).toEqual([
        ["audio_url_fetch_error", "Error", "audio-code-network", undefined, { error_code: "network" }],
      ]);
    } finally {
      view.unmount();
    }
  });

  it("fires audio_url_fetch_error once per audioId on final failure", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-once-1");
    try {
      await flushMs(4000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(errorEventCalls()).toHaveLength(1);
    } finally {
      view.unmount();
    }
  });

  it("renders a source link when the citation has a source URL", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;
    const sourceDoc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        title: "Talk",
        type: "audio",
        library: "treasures",
        filename: "missing-talk.mp3",
        source: "https://example.com/original-talk",
      },
    };

    const view = renderPlayer("audio-link-1", { sourceDoc });
    try {
      await flushMs(4000);
      const link = screen.getByRole("link", { name: "Open source" });
      expect(link).toHaveAttribute("href", "https://example.com/original-talk");
      expect(screen.getByRole("alert")).toHaveTextContent(/Audio access error/);
    } finally {
      view.unmount();
    }
  });

  it("does not render a source link for an unsafe href", async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockFetchResponse(401, { message: "Authentication required" }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const sourceDoc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        title: "Talk",
        type: "audio",
        library: "treasures",
        filename: "missing-talk.mp3",
        source: "javascript:alert(1)",
      },
    };

    const view = renderPlayer("audio-unsafe-link", { sourceDoc });
    try {
      await flushTicks();
      expect(screen.getByRole("alert")).toHaveTextContent(/Audio access error/);
      expect(screen.queryByRole("link", { name: "Open source" })).not.toBeInTheDocument();
    } finally {
      view.unmount();
    }
  });

  it("renders the error message without a source link when the citation has no URL", async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = renderPlayer("audio-link-none");
    try {
      await flushMs(4000);
      expect(screen.getByRole("alert")).toHaveTextContent(/Audio access error/);
      expect(screen.queryByRole("link", { name: "Open source" })).not.toBeInTheDocument();
    } finally {
      view.unmount();
    }
  });
});
