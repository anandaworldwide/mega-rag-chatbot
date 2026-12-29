import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AudioPlayer } from "@/components/AudioPlayer";
import { AudioProvider } from "@/contexts/AudioContext";
import { logEvent } from "@/utils/client/analytics";
import { clearAudioUrlFetchGuard } from "@/utils/client/audioUrlFetchGuard";

jest.mock("@/hooks/useAudioPlayer", () => {
  const ReactRuntime = jest.requireActual("react") as typeof React;
  return {
    useAudioPlayer: () => {
      const [isPlaying, setIsPlaying] = ReactRuntime.useState(false);
      return {
        audioRef: { current: document.createElement("audio") },
        isPlaying,
        currentTime: 0,
        duration: 60,
        togglePlayPause: () => setIsPlaying((playing: boolean) => !playing),
        setAudioTime: jest.fn(),
        error: null,
        isSeeking: false,
      };
    },
  };
});

jest.mock("@/utils/client/getSecureAudioUrl", () => ({
  getCachedSecureAudioUrl: jest.fn().mockResolvedValue("https://secure.example/audio.mp3"),
  clearAudioUrlCache: jest.fn(),
}));

jest.mock("@/utils/client/analytics", () => ({
  logEvent: jest.fn(),
}));

jest.mock("@/utils/client/tokenManager", () => ({
  getToken: jest.fn().mockResolvedValue("valid-jwt-token"),
}));

describe("AudioPlayer playback isolation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearAudioUrlFetchGuard();
  });

  it("gives two citations of the same file distinct playback ids and pauses the other", async () => {
    await act(async () => {
      render(
        <AudioProvider>
          <AudioPlayer
            src="talk-a.mp3"
            startTime={0}
            audioId="audio_hash123_0"
            fetchKey="audio:doc1:treasures:talk-a.mp3"
            library="treasures"
          />
          <AudioPlayer
            src="talk-a.mp3"
            startTime={10}
            audioId="audio_hash123_1"
            fetchKey="audio:doc1:treasures:talk-a.mp3"
            library="treasures"
          />
        </AudioProvider>
      );
    });

    const playButtons = screen.getAllByLabelText("Play audio");
    expect(playButtons).toHaveLength(2);
    expect(playButtons[0]).not.toBeDisabled();
    expect(playButtons[1]).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(playButtons[0]);
    });
    expect(screen.getByLabelText("Pause audio")).toBeInTheDocument();
    expect(screen.getAllByLabelText("Play audio")).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Play audio"));
    });
    expect(screen.getAllByLabelText("Pause audio")).toHaveLength(1);
    expect(screen.getAllByLabelText("Play audio")).toHaveLength(1);

    const playEvents = jest.mocked(logEvent).mock.calls.filter((call) => call[0] === "play_audio");
    expect(playEvents).toEqual([
      ["play_audio", "Engagement", "audio_hash123_0"],
      ["play_audio", "Engagement", "audio_hash123_1"],
    ]);
    const serialized = JSON.stringify(jest.mocked(logEvent).mock.calls);
    expect(serialized).not.toContain("talk-a.mp3");
    expect(serialized).not.toContain("treasures/");
  });
});
