/** @jest-environment node */

import { quotaOpsAlert } from "@/utils/server/chatOpsAlertCopy";

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe("quotaOpsAlert", () => {
  const prev = {
    SITE_ID: process.env.SITE_ID,
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
    NEXT_PUBLIC_BASE_URL: process.env.NEXT_PUBLIC_BASE_URL,
    XAI_API_KEY: process.env.XAI_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };

  afterEach(() => {
    restoreEnv("SITE_ID", prev.SITE_ID);
    restoreEnv("VERCEL_URL", prev.VERCEL_URL);
    restoreEnv("VERCEL_PROJECT_PRODUCTION_URL", prev.VERCEL_PROJECT_PRODUCTION_URL);
    restoreEnv("NEXT_PUBLIC_BASE_URL", prev.NEXT_PUBLIC_BASE_URL);
    restoreEnv("XAI_API_KEY", prev.XAI_API_KEY);
    restoreEnv("OPENAI_API_KEY", prev.OPENAI_API_KEY);
  });

  test("includes xAI env var, last 4 characters, and team phrase", () => {
    process.env.SITE_ID = "test-public";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "https://chat.example.test";
    delete process.env.NEXT_PUBLIC_BASE_URL;
    delete process.env.VERCEL_URL;
    process.env.XAI_API_KEY = "xai-ops-alert-key-1234";

    const teamPhrase = "Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56";
    const alert = quotaOpsAlert("xAI (Grok)", undefined, { teamPhrase });

    expect(alert.body).toContain("API key env var: XAI_API_KEY (...1234)");
    expect(alert.body).toContain(teamPhrase);
    expect(alert.body).not.toContain("xai-ops-alert-key-1234");
  });

  test("includes OpenAI env var and last 4 characters", () => {
    process.env.OPENAI_API_KEY = "sk-openai-ops-key-4321";
    const alert = quotaOpsAlert("OpenAI");
    expect(alert.body).toContain("API key env var: OPENAI_API_KEY (...4321)");
    expect(alert.body).not.toContain("sk-openai-ops-key-4321");
  });

  test("uses unset and short instead of echoing the raw value", () => {
    delete process.env.XAI_API_KEY;
    expect(quotaOpsAlert("xAI (Grok)").body).toContain("API key env var: XAI_API_KEY (unset)");

    process.env.OPENAI_API_KEY = "shorty";
    expect(quotaOpsAlert("OpenAI").body).toContain("API key env var: OPENAI_API_KEY (short)");
    expect(quotaOpsAlert("OpenAI").body).not.toContain("shorty");
  });

  test("formats unknown provider without reading OPENAI_API_KEY", () => {
    process.env.OPENAI_API_KEY = "sk-should-not-be-read-9999";
    const alert = quotaOpsAlert("unknown");
    expect(alert.subject).toContain("unknown");
    expect(alert.body).toContain("API key env var: unknown (unset)");
    expect(alert.body).not.toContain("OPENAI_API_KEY");
    expect(alert.body).not.toContain("sk-should-not-be-read-9999");
    expect(alert.body).not.toContain("...9999");
  });
});
