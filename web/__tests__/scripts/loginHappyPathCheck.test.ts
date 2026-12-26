/**
 * @jest-environment node
 */

import fs from "fs";
import os from "os";
import path from "path";
import {
  assertDailyCallsAreReadOnly,
  assertFullCheckHostAllowed,
  assertSafeToDeny,
  assertSignInPageHealthy,
  assertSiteHappyPathCheckEnabled,
  assertTestEmailNotWhitelisted,
  classifyLoginLinkResponse,
  DEFAULT_DENY_NOTE,
  findExpectedApprover,
  hostnameOf,
  isConfiguredProductionHost,
  isLoopbackHost,
  isScheduledGitHubRun,
  listEnabledHappyPathSiteIds,
  loadSiteHappyPathDefaults,
  parseCheckType,
  parseTarget,
  rawHtmlHasEmailInput,
  resolveEffectiveTarget,
  selectTestPendingRequests,
} from "../../scripts/login-happy-path-check/safety";
import { configFromEnv, LoginHappyPathCheck, type SignInUiFn } from "../../scripts/login-happy-path-check/run";
import { cli } from "../../scripts/loginHappyPathCheck";

const TEST_EMAIL = "login-happy-path-check@example.com";
const TEST_NAME = "Automated Test Login Happy Path Check";
const SITE_ID = "ananda"; // pragma: allowlist secret
const WORKFLOW_PATH = path.resolve(__dirname, "../../../.github/workflows/login-happy-path-check.yml");

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function htmlResponse(status: number, html: string): Response {
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html" },
  });
}

describe("Login happy-path safety rules", () => {
  it("refuses deny when the request email is not the dedicated test email", () => {
    expect(() =>
      assertSafeToDeny(
        {
          requestId: "req_other",
          requesterEmail: "someone@example.net",
          requesterName: TEST_NAME,
          status: "pending",
        },
        TEST_EMAIL,
        TEST_NAME
      )
    ).toThrow(/Refuse deny.*email does not match the dedicated test email/);
  });

  it("refuses deny when the request name is not the automated-test name", () => {
    expect(() =>
      assertSafeToDeny(
        {
          requestId: "req_name",
          requesterEmail: TEST_EMAIL,
          requesterName: "Real Person",
          status: "pending",
        },
        TEST_EMAIL,
        TEST_NAME
      )
    ).toThrow(/Refuse deny.*name is not the automated-test name/);
  });

  it("allows deny only for the test email and automated-test name", () => {
    expect(() =>
      assertSafeToDeny(
        {
          requestId: "req_ok",
          requesterEmail: TEST_EMAIL,
          requesterName: TEST_NAME,
          status: "pending",
        },
        TEST_EMAIL,
        TEST_NAME
      )
    ).not.toThrow();
  });

  it("keeps a leftover pending request with the wrong name out of the deny list", () => {
    const selected = selectTestPendingRequests(
      [
        {
          requestId: "req_other",
          requesterEmail: "human@example.net",
          requesterName: TEST_NAME,
          status: "pending",
        },
        {
          requestId: "req_wrong_name",
          requesterEmail: TEST_EMAIL,
          requesterName: "Not Automated",
          status: "pending",
        },
        {
          requestId: "req_ok",
          requesterEmail: TEST_EMAIL,
          requesterName: TEST_NAME,
          status: "pending",
        },
      ],
      TEST_EMAIL,
      TEST_NAME
    );
    expect(selected.safe.map((item) => item.requestId)).toEqual(["req_ok"]);
    expect(selected.blocked.map((item) => item.requestId)).toEqual(["req_wrong_name"]);
  });

  it("turns the check on from site config, not from a repository enable variable", () => {
    const enabled = listEnabledHappyPathSiteIds();
    expect(enabled).toEqual([SITE_ID]);
    const site = loadSiteHappyPathDefaults(SITE_ID);
    expect(site.enabled).toBe(true);
    expect(site.requireLogin).toBe(true);
    expect(site.requesterName).toBe("Automated Test Luca Happy Path Check");
    expect(site.expectedApproverName).toBe("Michael Olivier");
    expect(site.productionBaseUrl).toMatch(/^https:\/\//);
    expect(() => assertSiteHappyPathCheckEnabled(site)).not.toThrow();
  });

  it("keeps the check off for sites that do not enable it", () => {
    for (const siteId of ["ananda-public", "jairam", "crystal", "photo"]) { // pragma: allowlist secret
      const site = loadSiteHappyPathDefaults(siteId); // pragma: allowlist secret
      expect(site.enabled).toBe(false);
      expect(() => assertSiteHappyPathCheckEnabled(site)).toThrow(
        /Login happy-path check is off|requires requireLogin/
      );
    }
  });

  it("blocks a manual full check on a production host and allows a scheduled GitHub Actions full check", () => {
    const productionUrl = loadSiteHappyPathDefaults(SITE_ID).productionBaseUrl;
    expect(isScheduledGitHubRun("true", "schedule")).toBe(true);
    expect(isScheduledGitHubRun("true", "workflow_dispatch")).toBe(false);
    expect(isScheduledGitHubRun(undefined, "schedule")).toBe(false);
    expect(isScheduledGitHubRun("TRUE", "schedule")).toBe(false);
    expect(() => assertFullCheckHostAllowed("full", productionUrl, undefined, undefined)).toThrow(
      /Full check against a non-loopback host is blocked for manual runs/
    );
    expect(() =>
      assertFullCheckHostAllowed("full", productionUrl, "true", "workflow_dispatch")
    ).toThrow(/Full check against a non-loopback host is blocked for manual runs/);
    expect(() => assertFullCheckHostAllowed("full", productionUrl, undefined, "schedule")).toThrow(
      /Full check against a non-loopback host is blocked for manual runs/
    );
    expect(() => assertFullCheckHostAllowed("full", productionUrl, "true", "schedule")).not.toThrow();
    expect(() => assertFullCheckHostAllowed("daily", productionUrl, undefined, undefined)).not.toThrow();
    expect(() => assertFullCheckHostAllowed("full", "http://127.0.0.1:3000", undefined, undefined)).not.toThrow();
    expect(() => assertFullCheckHostAllowed("full", "http://localhost:3000", undefined, undefined)).not.toThrow(); // pragma: allowlist secret
    expect(() => assertFullCheckHostAllowed("full", "http://[::1]:3000", undefined, undefined)).not.toThrow();
  });

  it("treats an unknown remote host as production when the host list is empty", () => {
    expect(isConfiguredProductionHost("preview.example.test", [])).toBe(true);
    expect(isConfiguredProductionHost("127.0.0.1", [])).toBe(false);
    expect(
      isConfiguredProductionHost("preview.example.test", ["prod.example.test"])
    ).toBe(false);
  });

  it("normalizes host names before the production guard", () => {
    expect(hostnameOf("https://WWW.Luca.Ananda.org./login")).toBe("luca.ananda.org"); // pragma: allowlist secret
    expect(hostnameOf("https://luca.ananda.org.")).toBe("luca.ananda.org"); // pragma: allowlist secret
    expect(hostnameOf("http://127.0.0.1.:3000")).toBe("127.0.0.1");
    expect(hostnameOf("http://[::1]:3000")).toBe("::1");
    expect(isLoopbackHost("LocalHost.")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("luca.ananda.org")).toBe(false); // pragma: allowlist secret
  });

  it("treats configured production hosts as production even when the target flag is preview", () => {
    const site = loadSiteHappyPathDefaults(SITE_ID);
    expect(resolveEffectiveTarget("preview", site.productionBaseUrl, site.productionHosts)).toBe("production");
    expect(resolveEffectiveTarget("local", "http://127.0.0.1:3000", site.productionHosts)).toBe("local");
  });

  it("requires an explicit check type and target", () => {
    expect(() => parseCheckType(undefined)).toThrow(/Check type is required/);
    expect(() => parseTarget(undefined)).toThrow(/Target is required/);
    expect(parseCheckType("daily")).toBe("daily");
    expect(parseTarget("preview")).toBe("preview");
  });

  it("rejects a test email on the pre-approved domain whitelist", () => {
    expect(() => assertTestEmailNotWhitelisted("user@ananda.org", ["ananda.org"])).toThrow( // pragma: allowlist secret
      /pre-approved domain whitelist/
    );
    expect(() => assertTestEmailNotWhitelisted(TEST_EMAIL, ["ananda.org"])).not.toThrow(); // pragma: allowlist secret
  });

  it("selects the expected full name when another admin shares the first name", () => {
    const approver = findExpectedApprover(
      [
        {
          name: "United States",
          admins: [
            { name: "Michael Smith", email: "smith@example.org", location: "Other" },
            { name: "Michael Olivier", email: "olivier@example.org", location: "Nevada City, CA" },
          ],
        },
      ],
      "Michael Olivier"
    );
    expect(approver.email).toBe("olivier@example.org");
  });

  it("does not match a different full name that starts with the same letters", () => {
    expect(() =>
      findExpectedApprover(
        [
          {
            name: "United States",
            admins: [{ name: "Michaelson Olivier", email: "michaelson@example.org", location: "Other" }],
          },
        ],
        "Michael Olivier"
      )
    ).toThrow(/Admin list does not include Michael Olivier/);
  });

  it("fails when no admin has the expected full name", () => {
    expect(() =>
      findExpectedApprover(
        [
          {
            name: "United States",
            admins: [{ name: "Other Admin", email: "other@example.org", location: "Other" }],
          },
        ],
        "Michael Olivier"
      )
    ).toThrow(/Admin list does not include Michael Olivier/);
  });

  it("fails when more than one admin has the expected full name", () => {
    expect(() =>
      findExpectedApprover(
        [
          {
            name: "United States",
            admins: [
              { name: "Michael Olivier", email: "one@example.org", location: "A" },
              { name: "Michael Olivier", email: "two@example.org", location: "B" },
            ],
          },
        ],
        "Michael Olivier"
      )
    ).toThrow(/Admin list has more than one Michael Olivier/);
  });

  it("matches the expected full name without letter case or edge spaces", () => {
    const approver = findExpectedApprover(
      [
        {
          name: "United States",
          admins: [{ name: "  MICHAEL OLIVIER  ", email: "olivier@example.org", location: "Nevada City, CA" }],
        },
      ],
      " michael olivier "
    );
    expect(approver.email).toBe("olivier@example.org");
  });

  it("fails when an enabled site has no expectedApproverName", () => {
    expect(() =>
      assertSiteHappyPathCheckEnabled({
        siteId: "example",
        enabled: true,
        requireLogin: true,
        productionBaseUrl: "https://example.test",
        productionHosts: ["example.test"],
        requesterName: "Automated Test Login Happy Path Check",
      })
    ).toThrow(/has no happyPathCheck.expectedApproverName/);
  });

  it("classifies login-link responses without a known-user path", () => {
    expect(classifyLoginLinkResponse({ next: "request-approval" })).toBe("request-approval");
    expect(classifyLoginLinkResponse({ next: "request-pending" })).toBe("request-pending");
    expect(() => classifyLoginLinkResponse({ message: "login-link-sent" })).toThrow(/known user/);
    expect(() => classifyLoginLinkResponse({ message: "activation-sent" })).toThrow(/pre-approved/);
  });

  it("does not treat the word email in GET HTML as the email input", () => {
    const html =
      '<html><body><div id="__next"><main></main></div>' +
      '<script id="__NEXT_DATA__">{"contactEmail":"support@example.com","emailGreeting":"hello"}</script>' +
      "</body></html>";
    expect(/email/i.test(html)).toBe(true);
    expect(rawHtmlHasEmailInput(html)).toBe(false);
    expect(() => assertSignInPageHealthy(html, 200)).not.toThrow();
    expect(() => assertSignInPageHealthy(html, 500)).toThrow(/HTTP 500/);
    expect(() =>
      assertSignInPageHealthy(`<p>Failed to fetch admin approvers</p>`, 200)
    ).toThrow(/Failed to fetch admin approvers/);
    expect(rawHtmlHasEmailInput('<input id="email-input" type="email" />')).toBe(true);
  });
});

describe("Login happy-path workflow file", () => {
  it("keeps scheduled runs on and passes the base URL through an environment variable", () => {
    const yaml = fs.readFileSync(WORKFLOW_PATH, "utf8");
    expect(yaml).toContain("login-happy-path-check");
    expect(yaml).toContain('cron: "0 16 * * *"');
    expect(yaml).toContain('cron: "30 16 * * 2,5"');
    expect(yaml).toContain("default: preview");
    expect(yaml).not.toContain("LOGIN_CHECK_ENABLED");
    expect(yaml).not.toMatch(/if: github\.event_name != 'schedule'/);
    expect(yaml).toContain("Install Playwright Chromium");
    expect(yaml).toContain("npx playwright install --with-deps chromium");
    expect(yaml).toContain("LOGIN_CHECK_INPUT_BASE_URL: ${{ steps.select.outputs.base_url }}");
    expect(yaml).toContain('"${LOGIN_CHECK_INPUT_BASE_URL}"');
    expect(yaml).not.toContain('extra+=(--base-url "${{ steps.select.outputs.base_url }}")');
    expect(yaml).toContain("--label login-happy-path-check");
    expect(yaml).not.toContain("LOGIN_CHECK_EVENT");
    expect(yaml).not.toContain("LOGIN_CHECK_TEST_EMAIL");
    expect(yaml).not.toContain("LOGIN_CHECK_EXPECTED_APPROVER_NAME");
    expect(yaml).not.toContain("LOGIN_CHECK_EXPECTED_APPROVER_EMAIL");
    expect(yaml).not.toContain("vars.LOGIN_CHECK_BASE_URL");
    expect(yaml).not.toContain("LOGIN_CHECK_SITE_ID");
    expect(yaml).not.toContain("LOGIN_CHECK_REQUESTER_NAME");
    expect(yaml).not.toContain("LOGIN_CHECK_DENY_NOTE");
    expect(yaml).not.toContain("LOGIN_CHECK_WHITELIST_FILE");
    expect(yaml).not.toContain("LOGIN_CHECK_CONFIG_FILE");
    const cliSource = fs.readFileSync(path.resolve(__dirname, "../../scripts/loginHappyPathCheck.ts"), "utf8");
    expect(cliSource).not.toContain("LOGIN_CHECK_SITE_ID");
    expect(cliSource).not.toContain("LOGIN_CHECK_CONFIG_FILE");
  });
});

describe("Login happy-path CLI gates", () => {
  it("refuses a full check against a production host on a manual run", async () => {
    const site = loadSiteHappyPathDefaults(SITE_ID);
    const codePromise = cli(["--check", "full", "--target", "preview", "--base-url", site.productionBaseUrl, "--site-id", SITE_ID], {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
    });
    await expect(codePromise).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
  });

  it("refuses a local full check against production when LOGIN_CHECK_EVENT is schedule", async () => {
    const env = { ...process.env };
    delete env.GITHUB_ACTIONS;
    delete env.GITHUB_EVENT_NAME;
    const codePromise = cli(["--check", "full", "--target", "production", "--site-id", SITE_ID], {
      ...env,
      LOGIN_CHECK_EVENT: "schedule",
    });
    await expect(codePromise).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
  });

  it("refuses a site whose happy-path check is off", async () => {
    const codePromise = cli(["--check", "daily", "--target", "production", "--site-id", "jairam"], {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "schedule",
    });
    await expect(codePromise).rejects.toThrow(/Login happy-path check is off/);
  });
});

describe("Login happy-path HTTP checks", () => {
  const whitelistDir = fs.mkdtempSync(path.join(os.tmpdir(), "login-check-"));
  const whitelistPath = path.join(whitelistDir, `${SITE_ID}-whitelist.json`);

  beforeAll(() => {
    fs.writeFileSync(whitelistPath, JSON.stringify(["ananda.org", "crystalclarity.com"])); // pragma: allowlist secret
  });

  afterAll(() => {
    fs.rmSync(whitelistDir, { recursive: true, force: true });
  });

  function baseConfig(checkType: "daily" | "full") {
    return {
      checkType,
      target: "local" as const,
      baseUrl: "http://127.0.0.1:3999",
      testEmail: TEST_EMAIL,
      requesterName: TEST_NAME,
      denyNote: "Automated test denial. Login happy-path check. This is not a real access request.",
      expectedApproverName: "Michael Olivier",
      siteId: SITE_ID,
      whitelistPath,
      adminEmail: "admin@example.com",
      adminPassword: "test-password",
      githubActions: undefined,
      githubEventName: undefined,
      productionHosts: [],
    };
  }

  const mockSignInUi: SignInUiFn = async () => ({ outcome: "request-approval" });

  const remoteProductionUrls = [
    "https://ananda-chatbot-ananda-web-services-projects.vercel.app", // pragma: allowlist secret
    "https://luca.ananda.org", // pragma: allowlist secret
    "https://ananda-chatbot-git-main-ananda-web-services-projects.vercel.app", // pragma: allowlist secret
    "https://ananda-library-chatbot.vercel.app", // pragma: allowlist secret
    "https://ask.anandalibrary.org", // pragma: allowlist secret
    "https://luca.ananda.org.", // pragma: allowlist secret
  ] as const;

  it.each(remoteProductionUrls.flatMap((baseUrl) => (["preview", "local"] as const).map((target) => [baseUrl, target])))(
    "blocks a full check against %s with target %s and sends no request",
    async (baseUrl, target) => {
      let fetchCalls = 0;
      let uiCalls = 0;
      const check = new LoginHappyPathCheck(
        {
          ...baseConfig("full"),
          target,
          baseUrl,
          githubActions: "true",
          githubEventName: "workflow_dispatch",
        },
        async () => {
          fetchCalls += 1;
          throw new Error("network must not run");
        },
        async () => {
          uiCalls += 1;
          throw new Error("Playwright must not run");
        }
      );
      await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
      expect(fetchCalls).toBe(0);
      expect(uiCalls).toBe(0);
      expect(check.calls).toEqual([]);
    }
  );

  it("blocks a full check when --base-url is a configured production host", async () => {
    let fetchCalls = 0;
    const site = loadSiteHappyPathDefaults(SITE_ID);
    const config = configFromEnv({
      checkType: "full",
      target: "preview",
      siteId: SITE_ID,
      baseUrl: site.productionBaseUrl,
      env: {
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "workflow_dispatch",
      },
    });
    expect(config.requesterName).toBe("Automated Test Luca Happy Path Check");
    const check = new LoginHappyPathCheck(
      config,
      async () => {
        fetchCalls += 1;
        throw new Error("network must not run");
      },
      async () => {
        throw new Error("Playwright must not run");
      }
    );
    await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
    expect(fetchCalls).toBe(0);
    expect(check.calls).toEqual([]);
  });

  it("blocks a local full check against production when LOGIN_CHECK_EVENT is schedule", async () => {
    let fetchCalls = 0;
    let uiCalls = 0;
    const config = configFromEnv({
      checkType: "full",
      target: "production",
      siteId: SITE_ID,
      env: {
        LOGIN_CHECK_EVENT: "schedule",
        LOGIN_CHECK_ADMIN_EMAIL: "admin@example.com",
        LOGIN_CHECK_ADMIN_PASSWORD: "test-password",
      },
    });
    expect(config.githubActions).toBeUndefined();
    expect(config.githubEventName).toBeUndefined();
    const check = new LoginHappyPathCheck(
      config,
      async () => {
        fetchCalls += 1;
        throw new Error("network must not run");
      },
      async () => {
        uiCalls += 1;
        throw new Error("Playwright must not run");
      }
    );
    await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
    expect(fetchCalls).toBe(0);
    expect(uiCalls).toBe(0);
    expect(check.calls).toEqual([]);
  });

  it("blocks a GitHub Actions workflow_dispatch full check against production", async () => {
    let fetchCalls = 0;
    let uiCalls = 0;
    const config = configFromEnv({
      checkType: "full",
      target: "production",
      siteId: SITE_ID,
      env: {
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        LOGIN_CHECK_ADMIN_EMAIL: "admin@example.com",
        LOGIN_CHECK_ADMIN_PASSWORD: "test-password",
      },
    });
    const check = new LoginHappyPathCheck(
      config,
      async () => {
        fetchCalls += 1;
        throw new Error("network must not run");
      },
      async () => {
        uiCalls += 1;
        throw new Error("Playwright must not run");
      }
    );
    await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
    expect(fetchCalls).toBe(0);
    expect(uiCalls).toBe(0);
    expect(check.calls).toEqual([]);
  });

  it("blocks a full check against production when GITHUB_EVENT_NAME is schedule and GITHUB_ACTIONS is not true", async () => {
    let fetchCalls = 0;
    let uiCalls = 0;
    const config = configFromEnv({
      checkType: "full",
      target: "production",
      siteId: SITE_ID,
      env: {
        GITHUB_EVENT_NAME: "schedule",
        LOGIN_CHECK_ADMIN_EMAIL: "admin@example.com",
        LOGIN_CHECK_ADMIN_PASSWORD: "test-password",
      },
    });
    expect(config.githubActions).toBeUndefined();
    expect(config.githubEventName).toBe("schedule");
    const check = new LoginHappyPathCheck(
      config,
      async () => {
        fetchCalls += 1;
        throw new Error("network must not run");
      },
      async () => {
        uiCalls += 1;
        throw new Error("Playwright must not run");
      }
    );
    await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked for manual runs/);
    expect(fetchCalls).toBe(0);
    expect(uiCalls).toBe(0);
    expect(check.calls).toEqual([]);
  });

  it("allows a GitHub Actions scheduled full check against the production URL", () => {
    const config = configFromEnv({
      checkType: "full",
      target: "production",
      siteId: SITE_ID,
      env: {
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "schedule",
        LOGIN_CHECK_ADMIN_EMAIL: "admin@example.com",
        LOGIN_CHECK_ADMIN_PASSWORD: "test-password",
      },
    });
    expect(config.githubActions).toBe("true");
    expect(config.githubEventName).toBe("schedule");
    expect(() =>
      assertFullCheckHostAllowed(config.checkType, config.baseUrl, config.githubActions, config.githubEventName)
    ).not.toThrow();
  });

  it("reads production URL and requester name from site configuration", () => {
    const site = loadSiteHappyPathDefaults(SITE_ID);
    const config = configFromEnv({
      checkType: "daily",
      target: "production",
      siteId: SITE_ID,
    });
    expect(config.baseUrl).toBe(site.productionBaseUrl);
    expect(config.requesterName).toBe("Automated Test Luca Happy Path Check");
    expect(config.testEmail).toBe(TEST_EMAIL);
    expect(config.expectedApproverName).toBe("Michael Olivier");
    expect(config.denyNote).toBe(DEFAULT_DENY_NOTE);
    expect(config.productionHosts.length).toBeGreaterThan(0);
  });

  it("reads site values from configuration and ignores removed environment variables", () => {
    const site = loadSiteHappyPathDefaults(SITE_ID);
    const config = configFromEnv({
      checkType: "daily",
      target: "production",
      siteId: SITE_ID,
      env: {
        LOGIN_CHECK_TEST_EMAIL: "override@example.com",
        LOGIN_CHECK_EXPECTED_APPROVER_NAME: "Someone Else",
        LOGIN_CHECK_EXPECTED_APPROVER_EMAIL: "someone@example.com",
        LOGIN_CHECK_BASE_URL: "https://override.example.test",
        LOGIN_CHECK_REQUESTER_NAME: "Override Requester",
        LOGIN_CHECK_DENY_NOTE: "Override deny note",
        LOGIN_CHECK_WHITELIST_FILE: path.join(os.tmpdir(), "missing-whitelist.json"),
        LOGIN_CHECK_CONFIG_FILE: path.join(os.tmpdir(), "missing-config.json"),
        LOGIN_CHECK_SITE_ID: "jairam",
      },
    });
    expect(config.baseUrl).toBe(site.productionBaseUrl);
    expect(config.testEmail).toBe(site.testEmail);
    expect(config.requesterName).toBe(site.requesterName);
    expect(config.expectedApproverName).toBe(site.expectedApproverName);
    expect(config.denyNote).toBe(DEFAULT_DENY_NOTE);
    expect(config.siteId).toBe(SITE_ID);
  });

  it("allows a scheduled full check against a production host and uses mock fetch only", async () => {
    const site = loadSiteHappyPathDefaults(SITE_ID);
    const pending = new Map<
      string,
      { requestId: string; requesterEmail: string; requesterName: string; status: string }
    >();
    const check = new LoginHappyPathCheck(
      {
        ...baseConfig("full"),
        target: "production",
        baseUrl: site.productionBaseUrl,
        githubActions: "true",
        githubEventName: "schedule",
        productionHosts: site.productionHosts,
      },
      async (url, init) => {
        const method = (init?.method || "GET").toUpperCase();
        const pathname = new URL(url).pathname;
        expect(url.startsWith(site.productionBaseUrl)).toBe(true);
        if (method === "GET" && pathname === "/login") {
          return htmlResponse(200, "<main></main>");
        }
        if (method === "POST" && pathname === "/api/auth/checkAuthMethod") {
          return jsonResponse(200, { hasPassword: false });
        }
        if (method === "POST" && pathname === "/api/auth/requestLoginLink") {
          return jsonResponse(200, { next: "request-approval" });
        }
        if (method === "GET" && pathname === "/api/admin/approvers") {
          return jsonResponse(200, {
            regions: [
              {
                name: "Global",
                admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Global" }],
              },
            ],
          });
        }
        if (method === "POST" && pathname === "/api/auth/loginWithPassword") {
          return jsonResponse(200, { message: "ok" }, { "Set-Cookie": "authToken=admin-jwt; Path=/" });
        }
        if (method === "GET" && pathname === "/api/admin/pendingRequests") {
          return jsonResponse(200, { requests: Array.from(pending.values()) });
        }
        if (method === "POST" && pathname === "/api/admin/requestApproval") {
          pending.set("req_scheduled", {
            requestId: "req_scheduled",
            requesterEmail: TEST_EMAIL,
            requesterName: TEST_NAME,
            status: "pending",
          });
          return jsonResponse(200, { requestId: "req_scheduled" });
        }
        if (method === "POST" && pathname === "/api/admin/pendingRequests") {
          pending.delete("req_scheduled");
          return jsonResponse(200, { message: "denied" });
        }
        return jsonResponse(404, { error: `unexpected ${method} ${pathname}` });
      },
      mockSignInUi
    );
    await check.run();
    expect(pending.size).toBe(0);
    expect(check.calls.length).toBeGreaterThan(0);
  });

  it("allows a full check against http://127.0.0.1:3000 with target local on a manual run", async () => {
    const pending = new Map<
      string,
      { requestId: string; requesterEmail: string; requesterName: string; status: string }
    >();
    const check = new LoginHappyPathCheck(
      {
        ...baseConfig("full"),
        target: "local",
        baseUrl: "http://127.0.0.1:3000",
      },
      async (url, init) => {
        const method = (init?.method || "GET").toUpperCase();
        const pathname = new URL(url).pathname;
        expect(url.startsWith("http://127.0.0.1:3000")).toBe(true);
        if (method === "GET" && pathname === "/login") {
          return htmlResponse(200, "<main></main>");
        }
        if (method === "POST" && pathname === "/api/auth/checkAuthMethod") {
          return jsonResponse(200, { hasPassword: false });
        }
        if (method === "POST" && pathname === "/api/auth/requestLoginLink") {
          return jsonResponse(200, { next: "request-approval" });
        }
        if (method === "GET" && pathname === "/api/admin/approvers") {
          return jsonResponse(200, {
            regions: [
              {
                name: "Global",
                admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Global" }],
              },
            ],
          });
        }
        if (method === "POST" && pathname === "/api/auth/loginWithPassword") {
          return jsonResponse(200, { message: "ok" }, { "Set-Cookie": "authToken=admin-jwt; Path=/" });
        }
        if (method === "GET" && pathname === "/api/admin/pendingRequests") {
          return jsonResponse(200, { requests: Array.from(pending.values()) });
        }
        if (method === "POST" && pathname === "/api/admin/requestApproval") {
          pending.set("req_loopback", {
            requestId: "req_loopback",
            requesterEmail: TEST_EMAIL,
            requesterName: TEST_NAME,
            status: "pending",
          });
          return jsonResponse(200, { requestId: "req_loopback" });
        }
        if (method === "POST" && pathname === "/api/admin/pendingRequests") {
          pending.delete("req_loopback");
          return jsonResponse(200, { message: "denied" });
        }
        return jsonResponse(404, { error: `unexpected ${method} ${pathname}` });
      },
      mockSignInUi
    );
    await check.run();
    expect(pending.size).toBe(0);
    expect(check.calls.length).toBeGreaterThan(0);
  });

  it("daily check loads approvers while logged out and sends no POST", async () => {
    const methods: string[] = [];
    const check = new LoginHappyPathCheck(baseConfig("daily"), async (url, init) => {
      const method = (init?.method || "GET").toUpperCase();
      methods.push(method);
      expect(url).toBe("http://127.0.0.1:3999/api/admin/approvers");
      expect(init?.headers).toEqual(expect.not.objectContaining({ Authorization: expect.anything() }));
      return jsonResponse(200, {
        regions: [
          {
            name: "United States",
            admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Nevada City, CA" }],
          },
        ],
      });
    });

    await check.run();
    expect(methods).toEqual(["GET"]);
    assertDailyCallsAreReadOnly(check.calls);
  });

  it.each([
    ["email", { adminEmail: "", adminPassword: "test-password" }],
    ["password", { adminEmail: "admin@example.com", adminPassword: "" }],
  ])("stops a full check before any network call when the admin %s is empty", async (_label, credentials) => {
    let fetchCalls = 0;
    let uiCalls = 0;
    let requestApprovalCalls = 0;
    const check = new LoginHappyPathCheck(
      {
        ...baseConfig("full"),
        ...credentials,
      },
      async (url, init) => {
        fetchCalls += 1;
        const method = (init?.method || "GET").toUpperCase();
        const pathname = new URL(url).pathname;
        if (method === "POST" && pathname === "/api/admin/requestApproval") {
          requestApprovalCalls += 1;
        }
        throw new Error("network must not run");
      },
      async () => {
        uiCalls += 1;
        throw new Error("Playwright must not run");
      }
    );
    await expect(check.run()).rejects.toThrow(
      /Full check needs LOGIN_CHECK_ADMIN_EMAIL and LOGIN_CHECK_ADMIN_PASSWORD/
    );
    expect(fetchCalls).toBe(0);
    expect(uiCalls).toBe(0);
    expect(requestApprovalCalls).toBe(0);
    expect(check.calls).toEqual([]);
  });

  it("daily check runs without admin credentials", async () => {
    const methods: string[] = [];
    const check = new LoginHappyPathCheck(
      {
        ...baseConfig("daily"),
        adminEmail: undefined,
        adminPassword: undefined,
      },
      async (url, init) => {
        const method = (init?.method || "GET").toUpperCase();
        methods.push(method);
        expect(url).toBe("http://127.0.0.1:3999/api/admin/approvers");
        return jsonResponse(200, {
          regions: [
            {
              name: "United States",
              admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Nevada City, CA" }],
            },
          ],
        });
      }
    );
    await check.run();
    expect(methods).toEqual(["GET"]);
    assertDailyCallsAreReadOnly(check.calls);
  });

  it("full check submits one test request, then denies only that request", async () => {
    const pending = new Map<
      string,
      { requestId: string; requesterEmail: string; requesterName: string; status: string }
    >();
    const posts: string[] = [];

    const check = new LoginHappyPathCheck(baseConfig("full"), async (url, init) => {
      const method = (init?.method || "GET").toUpperCase();
      const parsed = new URL(url);
      const pathname = parsed.pathname;
      if (method !== "GET" && method !== "HEAD") {
        posts.push(`${method} ${pathname}`);
      }

      if (method === "GET" && pathname === "/login") {
        return htmlResponse(200, `<form><input type="email" name="email" /></form>`);
      }
      if (method === "POST" && pathname === "/api/auth/checkAuthMethod") {
        return jsonResponse(200, { hasPassword: false });
      }
      if (method === "POST" && pathname === "/api/auth/requestLoginLink") {
        return jsonResponse(200, { next: "request-approval" });
      }
      if (method === "GET" && pathname === "/api/admin/approvers") {
        return jsonResponse(200, {
          regions: [
            {
              name: "United States",
              admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Nevada City, CA" }],
            },
          ],
        });
      }
      if (method === "POST" && pathname === "/api/admin/requestApproval") {
        const body = JSON.parse(String(init?.body)) as {
          requesterEmail: string;
          requesterName: string;
          adminEmail: string;
        };
        expect(body.requesterEmail).toBe(TEST_EMAIL);
        expect(body.requesterName).toBe(TEST_NAME);
        expect(body.adminEmail).toBe("michael@example.org");
        const requestId = "req_test_1";
        pending.set(requestId, {
          requestId,
          requesterEmail: body.requesterEmail,
          requesterName: body.requesterName,
          status: "pending",
        });
        return jsonResponse(200, { message: "Approval request submitted successfully", requestId });
      }
      if (method === "POST" && pathname === "/api/auth/loginWithPassword") {
        return jsonResponse(200, { message: "ok" }, { "Set-Cookie": "authToken=admin-jwt; Path=/; HttpOnly" });
      }
      if (method === "GET" && pathname === "/api/admin/pendingRequests") {
        return jsonResponse(200, { requests: Array.from(pending.values()) });
      }
      if (method === "POST" && pathname === "/api/admin/pendingRequests") {
        const body = JSON.parse(String(init?.body)) as {
          requestId: string;
          action: string;
          privateNote: string;
        };
        expect(body.action).toBe("deny");
        expect(body.privateNote).toMatch(/Automated test denial/);
        const existing = pending.get(body.requestId);
        expect(existing).toBeDefined();
        expect(existing?.requesterEmail).toBe(TEST_EMAIL);
        expect(existing?.requesterName).toBe(TEST_NAME);
        pending.delete(body.requestId);
        return jsonResponse(200, { message: "Request denied successfully", requestId: body.requestId });
      }
      return jsonResponse(404, { error: `unexpected ${method} ${pathname}` });
    }, mockSignInUi);

    await check.run();
    expect(pending.size).toBe(0);
    expect(posts.filter((item) => item.endsWith("/api/admin/requestApproval"))).toHaveLength(1);
    expect(posts.filter((item) => item.endsWith("/api/admin/pendingRequests"))).toHaveLength(1);
  });

  it("denies a leftover test-email request, and never denies a different email", async () => {
    const denied: string[] = [];
    const pendingRows = [
      {
        requestId: "req_human",
        requesterEmail: "human@example.net",
        requesterName: TEST_NAME,
        status: "pending",
      },
      {
        requestId: "req_left",
        requesterEmail: TEST_EMAIL,
        requesterName: TEST_NAME,
        status: "pending",
      },
    ];

    const check = new LoginHappyPathCheck(baseConfig("full"), async (url, init) => {
      const method = (init?.method || "GET").toUpperCase();
      const pathname = new URL(url).pathname;
      if (method === "GET" && pathname === "/login") {
        return htmlResponse(200, `<input type="email" />`);
      }
      if (method === "POST" && pathname === "/api/auth/checkAuthMethod") {
        return jsonResponse(200, { hasPassword: false });
      }
      if (method === "POST" && pathname === "/api/auth/requestLoginLink") {
        return jsonResponse(200, { next: "request-pending" });
      }
      if (method === "GET" && pathname === "/api/admin/approvers") {
        return jsonResponse(200, {
          regions: [
            {
              name: "Global",
              admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Global" }],
            },
          ],
        });
      }
      if (method === "POST" && pathname === "/api/auth/loginWithPassword") {
        return jsonResponse(200, { message: "ok" }, { "Set-Cookie": "authToken=admin-jwt; Path=/" });
      }
      if (method === "GET" && pathname === "/api/admin/pendingRequests") {
        return jsonResponse(200, { requests: pendingRows.filter((row) => row.status === "pending") });
      }
      if (method === "POST" && pathname === "/api/admin/pendingRequests") {
        const body = JSON.parse(String(init?.body)) as { requestId: string; action: string };
        const row = pendingRows.find((item) => item.requestId === body.requestId);
        if (!row || row.requesterEmail !== TEST_EMAIL) {
          throw new Error("Test denied a request that is not the dedicated test email.");
        }
        row.status = "denied";
        denied.push(row.requestId);
        return jsonResponse(200, { message: "Request denied successfully", requestId: row.requestId });
      }
      if (method === "POST" && pathname === "/api/admin/requestApproval") {
        pendingRows.push({
          requestId: "req_new",
          requesterEmail: TEST_EMAIL,
          requesterName: TEST_NAME,
          status: "pending",
        });
        return jsonResponse(200, { requestId: "req_new" });
      }
      return jsonResponse(404, { error: `unexpected ${method} ${pathname}` });
    }, mockSignInUi);

    await check.run();
    expect(denied).toEqual(["req_left", "req_new"]);
    expect(pendingRows.find((row) => row.requestId === "req_human")?.status).toBe("pending");
  });

  it("fails with a clear message when a leftover test-email request has the wrong name", async () => {
    const denied: string[] = [];
    const check = new LoginHappyPathCheck(baseConfig("full"), async (url, init) => {
      const method = (init?.method || "GET").toUpperCase();
      const pathname = new URL(url).pathname;
      if (method === "GET" && pathname === "/login") {
        return htmlResponse(200, `<input type="email" />`);
      }
      if (method === "POST" && pathname === "/api/auth/checkAuthMethod") {
        return jsonResponse(200, { hasPassword: false });
      }
      if (method === "POST" && pathname === "/api/auth/requestLoginLink") {
        return jsonResponse(200, { next: "request-pending" });
      }
      if (method === "GET" && pathname === "/api/admin/approvers") {
        return jsonResponse(200, {
          regions: [
            {
              name: "Global",
              admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Global" }],
            },
          ],
        });
      }
      if (method === "POST" && pathname === "/api/auth/loginWithPassword") {
        return jsonResponse(200, { message: "ok" }, { "Set-Cookie": "authToken=admin-jwt; Path=/" });
      }
      if (method === "GET" && pathname === "/api/admin/pendingRequests") {
        return jsonResponse(200, {
          requests: [
            {
              requestId: "req_wrong_name",
              requesterEmail: TEST_EMAIL,
              requesterName: "Not Automated",
              status: "pending",
            },
          ],
        });
      }
      if (method === "POST" && pathname === "/api/admin/pendingRequests") {
        const body = JSON.parse(String(init?.body)) as { requestId: string };
        denied.push(body.requestId);
        return jsonResponse(200, { message: "denied" });
      }
      return jsonResponse(404, { error: `unexpected ${method} ${pathname}` });
    }, mockSignInUi);

    await expect(check.run()).rejects.toThrow(/name is not the automated-test name|Refuse deny/);
    expect(denied).toEqual([]);
  });

  it("full check calls the Playwright sign-in UI", async () => {
    let uiCalls = 0;
    const rows: Array<{ requestId: string; requesterEmail: string; requesterName: string; status: string }> = [];
    const ui: SignInUiFn = async (options) => {
      uiCalls += 1;
      expect(options.testEmail).toBe(TEST_EMAIL);
      expect(options.baseUrl).toBe("http://127.0.0.1:3999");
      return { outcome: "request-approval" };
    };
    const check = new LoginHappyPathCheck(
      baseConfig("full"),
      async (url, init) => {
        const method = (init?.method || "GET").toUpperCase();
        const pathname = new URL(url).pathname;
        if (method === "GET" && pathname === "/login") {
          return htmlResponse(200, "<main></main>");
        }
        if (method === "POST" && pathname === "/api/auth/checkAuthMethod") {
          return jsonResponse(200, { hasPassword: false });
        }
        if (method === "POST" && pathname === "/api/auth/requestLoginLink") {
          return jsonResponse(200, { next: "request-approval" });
        }
        if (method === "GET" && pathname === "/api/admin/approvers") {
          return jsonResponse(200, {
            regions: [
              {
                name: "Global",
                admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Global" }],
              },
            ],
          });
        }
        if (method === "POST" && pathname === "/api/auth/loginWithPassword") {
          return jsonResponse(200, { message: "ok" }, { "Set-Cookie": "authToken=admin-jwt; Path=/" });
        }
        if (method === "GET" && pathname === "/api/admin/pendingRequests") {
          return jsonResponse(200, { requests: rows.filter((row) => row.status === "pending") });
        }
        if (method === "POST" && pathname === "/api/admin/requestApproval") {
          rows.push({
            requestId: "req_ui",
            requesterEmail: TEST_EMAIL,
            requesterName: TEST_NAME,
            status: "pending",
          });
          return jsonResponse(200, { requestId: "req_ui" });
        }
        if (method === "POST" && pathname === "/api/admin/pendingRequests") {
          const body = JSON.parse(String(init?.body)) as { requestId: string };
          const row = rows.find((item) => item.requestId === body.requestId);
          if (row) {
            row.status = "denied";
          }
          return jsonResponse(200, { message: "denied" });
        }
        return jsonResponse(404, { error: `unexpected ${method} ${pathname}` });
      },
      ui
    );
    await check.run();
    expect(uiCalls).toBe(1);
  });

});
