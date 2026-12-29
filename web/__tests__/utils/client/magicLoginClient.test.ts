import {
  classifyMagicLoginFailure,
  firstQueryValue,
  loginRecoveryHref,
  logMagicLoginResult,
  safePrefillEmail,
} from "@/utils/client/magicLoginClient";
import { logEvent } from "@/utils/client/analytics";

jest.mock("@/utils/client/analytics", () => ({
  logEvent: jest.fn(),
}));

const mockLogEvent = logEvent as jest.MockedFunction<typeof logEvent>;

describe("magicLoginClient", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("reads the first query value", () => {
    expect(firstQueryValue("a")).toBe("a");
    expect(firstQueryValue(["b", "c"])).toBe("b");
    expect(firstQueryValue(undefined)).toBeUndefined();
  });

  it("accepts a valid email for prefill", () => {
    expect(safePrefillEmail("user@example.com")).toBe("user@example.com");
    expect(safePrefillEmail("user%40example.com")).toBe("user@example.com");
  });

  it("rejects unsafe email values", () => {
    expect(safePrefillEmail("not-an-email")).toBeUndefined();
    expect(safePrefillEmail("<script>@example.com")).toBeUndefined();
    expect(safePrefillEmail(undefined)).toBeUndefined();
  });

  it("builds a recovery href with a safe email only", () => {
    expect(loginRecoveryHref("user@example.com")).toBe("/login?email=user%40example.com");
    expect(loginRecoveryHref("not-an-email")).toBe("/login");
  });

  it("maps API failures to result statuses", () => {
    expect(classifyMagicLoginFailure("MISSING_PARAMS")).toBe("missing_params");
    expect(classifyMagicLoginFailure("EXPIRED")).toBe("expired");
    expect(classifyMagicLoginFailure("USED")).toBe("used");
    expect(classifyMagicLoginFailure(undefined, "Link expired")).toBe("expired");
    expect(classifyMagicLoginFailure(undefined, "Missing token or email")).toBe("missing_params");
    expect(classifyMagicLoginFailure(undefined, "nope")).toBe("used");
  });

  it("logs magic_login_result with status and ua_class", () => {
    logMagicLoginResult(
      "expired",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
    );

    expect(mockLogEvent).toHaveBeenCalledWith("magic_login_result", "Auth", "expired", undefined, {
      status: "expired",
      ua_class: "ios_inapp",
    });
  });
});
