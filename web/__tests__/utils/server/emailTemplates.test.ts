import { generateEmailContent, createEmailParams } from "@/utils/server/emailTemplates";

// Mock loadSiteConfigSync
jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn(() => ({
    name: "Test Site",
    shortname: "TestSite",
    emailGreeting: "Hello there!",
    loginImage: "test-logo.png",
  })),
}));

// Mock environment variables
const originalEnv = process.env;
beforeEach(() => {
  process.env = {
    ...originalEnv,
    NEXT_PUBLIC_BASE_URL: "https://test.example.com",
  };
});

afterEach(() => {
  process.env = originalEnv;
});

describe("emailTemplates", () => {
  describe("generateEmailContent", () => {
    it("should generate HTML and text versions with default values", () => {
      const result = generateEmailContent({
        message: "This is a test message.\n\nWith multiple lines.",
      });

      expect(result.text).toContain("Hello there!");
      expect(result.text).toContain("This is a test message.");

      expect(result.html).toContain("Hello there!");
      expect(result.html).toContain("This is a test message.");
      expect(result.html).toContain("<!DOCTYPE html>");
      expect(result.html).toContain("test-logo.png");
    });

    it("should use custom greeting when provided", () => {
      const result = generateEmailContent({
        greeting: "Custom greeting!",
        message: "Test message",
      });

      expect(result.text).toContain("Custom greeting!");
      expect(result.html).toContain("Custom greeting!");
    });

    it("should include login image when configured", () => {
      const result = generateEmailContent({
        message: "Test message",
        baseUrl: "https://custom.example.com",
      });

      expect(result.html).toContain("https://custom.example.com/test-logo.png");
      expect(result.html).toContain('<img src="https://custom.example.com/test-logo.png"');
    });

    it("should not include login image when loginImageUrl is null", () => {
      const result = generateEmailContent({
        message: "Test message",
        loginImageUrl: null,
      });

      expect(result.html).not.toContain("<img src=");
      expect(result.html).not.toContain("login-image");
    });

    it("should handle multiline messages correctly", () => {
      const message = "Line 1\n\nLine 2\nLine 3";
      const result = generateEmailContent({ message });

      expect(result.text).toContain("Line 1\n\nLine 2\nLine 3");
      expect(result.html).toContain("Line 1\n\nLine 2\nLine 3");
    });

    it("should include one-click unsubscribe link and settings link when unsubscribeUrl is provided", () => {
      const result = generateEmailContent({
        message: "Test message",
        unsubscribeUrl: "https://example.com/unsubscribe?token=abc123",
      });

      // Check HTML version
      expect(result.html).toContain("One-click unsubscribe");
      expect(result.html).toContain('href="https://example.com/unsubscribe?token=abc123"');
      expect(result.html).toContain("manage all email preferences");
      expect(result.html).toContain('href="https://test.example.com/settings"');

      // Check text version
      expect(result.text).toContain("One-click unsubscribe: https://example.com/unsubscribe?token=abc123");
      expect(result.text).toContain("(or manage all email preferences: https://test.example.com/settings)");
    });

    it("should not include unsubscribe section when unsubscribeUrl is not provided", () => {
      const result = generateEmailContent({
        message: "Test message",
      });

      expect(result.html).not.toContain("One-click unsubscribe");
      expect(result.html).not.toContain("manage all email preferences");
      expect(result.text).not.toContain("One-click unsubscribe");
    });

    it("should include subscription reason text for onboarding emails", () => {
      const result = generateEmailContent({
        message: "Test message",
        unsubscribeUrl: "https://example.com/unsubscribe",
        emailCategory: "onboarding",
      });

      expect(result.html).toContain("getting started tips");
      expect(result.text).toContain("getting started tips");
    });

    it("should include subscription reason text for special day emails", () => {
      const result = generateEmailContent({
        message: "Test message",
        unsubscribeUrl: "https://example.com/unsubscribe",
        emailCategory: "specialDay",
      });

      expect(result.html).toContain("special occasion notifications");
      expect(result.text).toContain("special occasion notifications");
    });

    it("should include subscription reason text for reengagement emails", () => {
      const result = generateEmailContent({
        message: "Test message",
        unsubscribeUrl: "https://example.com/unsubscribe",
        emailCategory: "reengagement",
      });

      expect(result.html).toContain("return reminders");
      expect(result.text).toContain("return reminders");
    });

    it("should include subscription reason text for NPS survey emails", () => {
      const result = generateEmailContent({
        message: "Test message",
        unsubscribeUrl: "https://example.com/unsubscribe",
        emailCategory: "nps",
      });

      expect(result.html).toContain("feedback requests");
      expect(result.text).toContain("feedback requests");
    });

    it("should include generic subscription reason text when no category specified", () => {
      const result = generateEmailContent({
        message: "Test message",
        unsubscribeUrl: "https://example.com/unsubscribe",
      });

      expect(result.html).toContain("subscribed to TestSite updates");
      expect(result.text).toContain("subscribed to TestSite updates");
    });

    it("keeps trusted HTML in the message and greeting slots", () => {
      const result = generateEmailContent({
        greeting: "Hi O&#039;Brien,",
        message: `Click <a href="https://example.com/start">here</a>`,
      });

      expect(result.html).toContain('<a href="https://example.com/start">');
      expect(result.html).not.toContain("&lt;a");
      expect(result.html).toContain("O&#039;Brien");
      expect(result.html).not.toContain("O&amp;#039;Brien");
    });
  });

  describe("createEmailParams", () => {
    it("should create proper SES email parameters", () => {
      const params = createEmailParams("from@example.com", "to@example.com", "Test Subject", {
        message: "Test message content",
      });

      expect(params.Source).toBe("from@example.com");
      expect(params.Destination.ToAddresses).toEqual(["to@example.com"]);
      expect(params.Message.Subject.Data).toBe("Test Subject");
      expect(params.Message.Body.Html?.Data).toContain("Test message content");
      expect(params.Message.Body.Text?.Data).toContain("Test message content");
    });

    it("adds CC addresses and skips duplicates of the To address", () => {
      const params = createEmailParams(
        "from@example.com",
        "to@example.com",
        "Test Subject",
        { message: "Test message content" },
        ["cc@example.com", "to@example.com", "cc@example.com"]
      );

      expect(params.Destination.ToAddresses).toEqual(["to@example.com"]);
      expect(params.Destination.CcAddresses).toEqual(["cc@example.com"]);
    });

    it("escapes apostrophes and HTML in the HTML body", () => {
      const params = createEmailParams("from@example.com", "to@example.com", "Test Subject", {
        greeting: "Hi O'Brien,",
        message: `I didn't like the "search" (Kriya) [initiation] <script>alert(1)</script>`,
        actionUrl: "https://example.com/review",
        actionText: "Review Request",
      });

      const text = params.Message.Body.Text?.Data || "";
      const html = params.Message.Body.Html?.Data || "";

      expect(text).toContain("didn't");
      expect(text).not.toContain("didn''t");
      expect(html).toContain("didn&#039;t");
      expect(html).toContain("O&#039;Brien");
      expect(html).toContain("&quot;search&quot;");
      expect(html).toContain("(Kriya) [initiation]");
      expect(html).toContain("&lt;script&gt;");
      expect(html).not.toContain("<script>");
      expect(html).toContain('<a href="https://example.com/review"');
      expect(html).not.toContain("&lt;a");
      expect(html).not.toContain("O&amp;#039;Brien");
    });
  });
});
