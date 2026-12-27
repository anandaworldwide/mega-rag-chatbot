/** @jest-environment node */

import {
  extractAwsErrorCode,
  extractAwsHttpStatus,
  formatSesErrorMessage,
} from "@/utils/server/sesError";

describe("extractAwsErrorCode", () => {
  it("reads AWS SDK v3 Code, name, and httpStatusCode instead of UNKNOWN", () => {
    const error = {
      name: "Throttling",
      Code: "Throttling",
      message: "Rate exceeded",
      $metadata: { httpStatusCode: 400 },
    };

    expect(extractAwsErrorCode(error)).toBe("Throttling");
    expect(extractAwsHttpStatus(error)).toBe(400);
    expect(formatSesErrorMessage(error)).toBe("Rate exceeded (Code: Throttling, Status: 400)");
    expect(formatSesErrorMessage(error)).not.toContain("UNKNOWN");
  });

  it("uses name when Code is absent and skips a generic Error name", () => {
    const sdkV3Error = {
      name: "MessageRejected",
      message: "Temporary failure",
      $metadata: { httpStatusCode: 400 },
    };
    expect(extractAwsErrorCode(sdkV3Error)).toBe("MessageRejected");
    expect(extractAwsHttpStatus(sdkV3Error)).toBe(400);

    const genericError = new Error("plain failure");
    expect(extractAwsErrorCode(genericError)).toBe("UNKNOWN");
    expect(extractAwsHttpStatus(genericError)).toBe("UNKNOWN");
  });
});

describe("formatSesErrorMessage", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, CONTACT_EMAIL: "sender@example.com" };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("explains recipient unverified identity as SES Sandbox mode", () => {
    const error = {
      name: "MessageRejected",
      message:
        "Email address is not verified. The following identities failed the check in region US-WEST-1: user@example.com",
      $metadata: { httpStatusCode: 400 },
    };

    const formatted = formatSesErrorMessage(error, {
      from: "sender@example.com",
      to: "user@example.com",
    });

    expect(formatted).toContain("AWS SES in US-WEST-1 appears to be in Sandbox mode");
    expect(formatted).toContain("Sandbox mode allows email only to verified recipient addresses");
    expect(formatted).toContain("Request SES production access in US-WEST-1");
    expect(formatted).toContain("verify user@example.com for testing");
    expect(formatted).toContain("Failed identity: user@example.com");
    expect(formatted).toContain("Code: MessageRejected");
    expect(formatted).toContain("Status: 400");
    expect(formatted).not.toContain("UNKNOWN");
  });

  it("explains sender unverified identity for an angle-bracket From header", () => {
    const error = {
      name: "MessageRejected",
      Code: "MessageRejected",
      message:
        "Email address is not verified. The following identities failed the check in region EU-WEST-1: sender@example.com",
      $metadata: { httpStatusCode: 400 },
    };

    const formatted = formatSesErrorMessage(error, {
      from: "Site Support <sender@example.com>",
      to: "user@example.com",
    });

    expect(formatted).toContain("The configured sender identity (From) is not verified in AWS SES in EU-WEST-1");
    expect(formatted).toContain("Verify sender@example.com in EU-WEST-1");
    expect(formatted).toContain("Failed identity: sender@example.com");
    expect(formatted).toContain("Code: MessageRejected");
    expect(formatted).toContain("Status: 400");
    expect(formatted).not.toContain("Sandbox mode");
    expect(formatted).not.toContain("UNKNOWN");
  });

  it("explains both sender and recipient unverified identities", () => {
    const error = {
      name: "MessageRejected",
      message:
        "Email address is not verified. The following identities failed the check in region US-EAST-1: sender@example.com, user@example.com",
      $metadata: { httpStatusCode: 400 },
    };

    const formatted = formatSesErrorMessage(error, {
      from: "sender@example.com",
      to: "user@example.com",
    });

    expect(formatted).toContain("The configured sender identity (From) is not verified in AWS SES in US-EAST-1");
    expect(formatted).toContain("AWS SES in US-EAST-1 also appears to be in Sandbox mode");
    expect(formatted).toContain("Failed identities: sender@example.com, user@example.com");
    expect(formatted).toContain("Code: MessageRejected");
    expect(formatted).toContain("Status: 400");
    expect(formatted).not.toContain("UNKNOWN");
  });

  it("compares failed identities without case differences", () => {
    const error = {
      name: "MessageRejected",
      message:
        "Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: User@Example.com",
      $metadata: { httpStatusCode: 400 },
    };

    const formatted = formatSesErrorMessage(error, {
      from: "sender@example.com",
      to: "user@example.com",
    });

    expect(formatted).toContain("AWS SES in AP-SOUTHEAST-2 appears to be in Sandbox mode");
    expect(formatted).toContain("Failed identity: User@Example.com");
    expect(formatted).toContain("Code: MessageRejected");
  });
});
