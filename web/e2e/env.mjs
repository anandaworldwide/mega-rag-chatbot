/**
 * Fake env for the Playwright app process.
 * These values are not real secrets.
 * Do not print these values.
 */

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

export const E2E_APP_PORT = process.env.E2E_APP_PORT || "3000";
export const E2E_FIXTURE_PORT = process.env.E2E_FIXTURE_PORT || "4173";
export const E2E_APP_ORIGIN = `http://127.0.0.1:${E2E_APP_PORT}`;
export const E2E_FIXTURE_ORIGIN = `http://127.0.0.1:${E2E_FIXTURE_PORT}`;
export const E2E_SITE_ID = "ananda-public";

export function assertLoopbackOrigin(origin, label) {
  if (!LOOPBACK_ORIGIN_RE.test(origin)) {
    throw new Error(`${label} must be a localhost origin. Got a blocked value.`);
  }
}

export function applyE2eAppEnv() {
  assertLoopbackOrigin(E2E_APP_ORIGIN, "E2E app origin");
  process.env.E2E_MOCK_CHAT = "1";
  process.env.SITE_ID = E2E_SITE_ID;
  process.env.SITE = E2E_SITE_ID;
  process.env.NEXT_PUBLIC_SITE = E2E_SITE_ID;
  process.env.SKIP_ENV_VALIDATION = "true";
  process.env.NEXT_PUBLIC_BASE_URL = E2E_APP_ORIGIN;
  process.env.SECRET_KEY = "e2e-fake-secret-key";
  process.env.SECURE_TOKEN = "e2e-fake-secure-token";
  process.env.SECURE_TOKEN_HASH = "e2e-fake-secure-token-hash";
  process.env.GOOGLE_APPLICATION_CREDENTIALS = "{}";
  process.env.PINECONE_INDEX_NAME = "e2e-fake-index";
  process.env.PINECONE_INGEST_INDEX_NAME = "e2e-fake-ingest-index";
  process.env.PINECONE_API_KEY = "e2e-fake-pinecone-key";
  process.env.OPENAI_API_KEY = "e2e-fake-openai-key";
  process.env.ANTHROPIC_API_KEY = "e2e-fake-anthropic-key";
  process.env.XAI_API_KEY = "e2e-fake-xai-key";
  delete process.env.VERCEL;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  delete process.env.AWS_SESSION_TOKEN;
}
