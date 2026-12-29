import { classifyUserAgent } from "@/utils/client/userAgentClass";

describe("classifyUserAgent", () => {
  it("classifies iOS Safari", () => {
    expect(
      classifyUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
      )
    ).toBe("ios_safari");
  });

  it("classifies iOS in-app WKWebView used by Mail", () => {
    expect(
      classifyUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
      )
    ).toBe("ios_inapp");
  });

  it("classifies iOS Chrome as in-app", () => {
    expect(
      classifyUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/122.0.6261.62 Mobile/15E148 Safari/604.1"
      )
    ).toBe("ios_inapp");
  });

  it("classifies Android", () => {
    expect(
      classifyUserAgent(
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36"
      )
    ).toBe("android");
  });

  it("classifies desktop", () => {
    expect(
      classifyUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"
      )
    ).toBe("desktop");
  });

  it("classifies unknown agents as other", () => {
    expect(classifyUserAgent("")).toBe("other");
    expect(classifyUserAgent("curl/8.0")).toBe("other");
  });
});
