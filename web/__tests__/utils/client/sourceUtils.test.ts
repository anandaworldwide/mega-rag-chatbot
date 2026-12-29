import { Document } from "@langchain/core/documents";
import { DocMetadata } from "@/types/DocMetadata";
import { generateSourceId, generateSourceDeepLink, getCitationSourceHref, toSafeHttpHref } from "@/utils/client/sourceUtils";

describe("sourceUtils - generateSourceId", () => {
  it("returns audio hash-based ids when file_hash is available", () => {
    const audioDoc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        type: "audio",
        file_hash: "abc123hash",
      } as DocMetadata,
    };

    expect(generateSourceId(audioDoc)).toBe("source-audio-abc123hash");
  });

  it("falls back to sanitized filename and timestamp when no file_hash is present", () => {
    const audioDoc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        type: "audio",
        filename: "Bhaktan+-+Talk.mp3",
        start_time: 123.45,
      } as DocMetadata,
    };

    expect(generateSourceId(audioDoc)).toBe("source-audio-Bhaktan---Talk-mp3-123-45");
  });

  it("creates deterministic IDs for YouTube sources including start time", () => {
    const youtubeDoc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        type: "youtube",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        start_time: 45.8,
      } as DocMetadata,
    };

    expect(generateSourceId(youtubeDoc)).toBe("source-youtube-dQw4w9WgXcQ-45");
  });

  it("builds text source ids using title, library and source metadata", () => {
    const textDoc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        type: "text",
        title: "The Wisdom of Yogananda",
        library: "Crystal Clarity",
        source: "https://example.com/articles/wisdom?ref=chatbot",
      } as DocMetadata,
    };

    expect(generateSourceId(textDoc)).toBe("source-text-the-wisdom-of-yogananda-crystal-clarity-https---ex");
  });
});

describe("sourceUtils - generateSourceDeepLink", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    Object.defineProperty(window, "location", {
      value: {
        ...originalLocation,
        origin: "https://chat.example.com",
      },
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: originalLocation,
      writable: true,
    });
  });

  it("builds share URLs with generated source ids", () => {
    const doc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        type: "audio",
        file_hash: "hash999",
      } as DocMetadata,
    };

    expect(generateSourceDeepLink("doc-123", doc)).toBe("https://chat.example.com/share/doc-123#source-audio-hash999");
  });
});

describe("toSafeHttpHref", () => {
  it("allows http and https URLs", () => {
    expect(toSafeHttpHref("https://example.com/talk")).toBe("https://example.com/talk");
    expect(toSafeHttpHref("http://example.com/talk")).toBe("http://example.com/talk");
  });

  it("prefixes a missing protocol only for host-like values, matching SourcesList", () => {
    expect(toSafeHttpHref("example.com/talk")).toBe("https://example.com/talk");
    expect(toSafeHttpHref("www.example.com")).toBe("https://www.example.com/");
  });

  it("rejects javascript, data, and relative paths", () => {
    expect(toSafeHttpHref("javascript:alert(1)")).toBeNull();
    expect(toSafeHttpHref("data:text/html,hi")).toBeNull();
    expect(toSafeHttpHref("/local/path")).toBeNull();
    expect(toSafeHttpHref("../escape")).toBeNull();
    expect(toSafeHttpHref("//evil.example/path")).toBeNull();
    expect(toSafeHttpHref("relative/path")).toBeNull();
    expect(toSafeHttpHref("talks/missing-talk.mp3")).toBeNull();
  });
});

describe("getCitationSourceHref", () => {
  it("returns a safe href from citation metadata", () => {
    const doc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        title: "Talk",
        type: "audio",
        library: "treasures",
        source: "example.com/original",
      },
    };
    expect(getCitationSourceHref(doc)).toBe("https://example.com/original");
  });

  it("does not turn a relative citation value into an https URL", () => {
    const doc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        title: "Talk",
        type: "audio",
        library: "treasures",
        source: "relative/path",
      },
    };
    expect(getCitationSourceHref(doc)).toBeNull();
  });

  it("rejects an unsafe citation source", () => {
    const doc: Document<DocMetadata> = {
      pageContent: "",
      metadata: {
        title: "Talk",
        type: "audio",
        library: "treasures",
        source: "javascript:alert(1)",
      },
    };
    expect(getCitationSourceHref(doc)).toBeNull();
  });
});
