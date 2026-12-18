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
  assertScheduledRunAllowed,
  assertSignInPageHealthy,
  assertTestEmailNotWhitelisted,
  classifyLoginLinkResponse,
  findMichaelApprover,
  hostnameOf,
  isCheckEnabled,
  isLoopbackHost,
  parseCheckType,
  parseTarget,
  rawHtmlHasEmailInput,
  resolveEffectiveTarget,
  selectTestPendingRequests,
} from "../../scripts/luca-happy-path-check/safety";
import { configFromEnv, LucaHappyPathCheck, type SignInUiFn } from "../../scripts/luca-happy-path-check/run";
import { cli } from "../../scripts/lucaHappyPathCheck";

const TEST_EMAIL = "luca-happy-path-check@example.com";
const TEST_NAME = "Automated Test Luca Happy Path Check";
const WORKFLOW_PATH = path.resolve(__dirname, "../../../.github/workflows/luca-happy-path-check.yml");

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

describe("Luca happy-path safety rules", () => {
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

  it("treats the schedule as off unless LUCA_CHECK_ENABLED is true", () => {
    expect(isCheckEnabled(undefined)).toBe(false);
    expect(isCheckEnabled("")).toBe(false);
    expect(isCheckEnabled("false")).toBe(false);
    expect(isCheckEnabled("true")).toBe(true);
    expect(() => assertScheduledRunAllowed(undefined)).toThrow(/Scheduled Luca happy-path check is off/);
    expect(() => assertScheduledRunAllowed("true")).not.toThrow();
  });

  it("blocks a full check on a non-loopback host unless LUCA_CHECK_ENABLED is true", () => {
    expect(() => assertFullCheckHostAllowed("full", "https://luca.ananda.org", undefined)).toThrow( // pragma: allowlist secret
      /Full check against a non-loopback host is blocked/
    );
    expect(() =>
      assertFullCheckHostAllowed(
        "full",
        "https://ananda-chatbot-ananda-web-services-projects.vercel.app", // pragma: allowlist secret
        undefined
      )
    ).toThrow(/Full check against a non-loopback host is blocked/);
    expect(() => assertFullCheckHostAllowed("daily", "https://luca.ananda.org", undefined)).not.toThrow(); // pragma: allowlist secret
    expect(() => assertFullCheckHostAllowed("full", "http://127.0.0.1:3000", undefined)).not.toThrow();
    expect(() => assertFullCheckHostAllowed("full", "http://localhost:3000", undefined)).not.toThrow(); // pragma: allowlist secret
    expect(() => assertFullCheckHostAllowed("full", "http://[::1]:3000", undefined)).not.toThrow();
    expect(() => assertFullCheckHostAllowed("full", "https://luca.ananda.org", "true")).not.toThrow(); // pragma: allowlist secret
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

  it("treats every remote host as production even when the target flag is preview", () => {
    expect(resolveEffectiveTarget("preview", "https://luca.ananda.org")).toBe("production"); // pragma: allowlist secret
    expect(
      resolveEffectiveTarget("local", "https://ananda-chatbot-ananda-web-services-projects.vercel.app") // pragma: allowlist secret
    ).toBe("production");
    expect(resolveEffectiveTarget("local", "http://127.0.0.1:3000")).toBe("local");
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

  it("selects Michael from the admin list", () => {
    const michael = findMichaelApprover(
      [
        {
          name: "United States",
          admins: [{ name: "Michael Olivier", email: "michael@example.org", location: "Nevada City, CA" }],
        },
      ],
      "Michael"
    );
    expect(michael.email).toBe("michael@example.org");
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

describe("Luca happy-path workflow file", () => {
  it("keeps scheduled runs off unless LUCA_CHECK_ENABLED is true", () => {
    const yaml = fs.readFileSync(WORKFLOW_PATH, "utf8");
    expect(yaml).toContain("luca-happy-path-check");
    expect(yaml).toContain('cron: "0 16 * * *"');
    expect(yaml).toContain('cron: "30 16 * * 2,5"');
    expect(yaml).toMatch(/vars\.LUCA_CHECK_ENABLED == 'true'/);
    expect(yaml).toContain("default: preview");
    expect(yaml).toMatch(/if: github\.event_name != 'schedule' \|\| vars\.LUCA_CHECK_ENABLED == 'true'/);
    expect(yaml).not.toMatch(/LUCA_CHECK_ENABLED:\s*['"]?true['"]?/);
    expect(yaml).toContain("Install Playwright Chromium");
    expect(yaml).toContain("npx playwright install --with-deps chromium");
    expect(yaml).toContain("LUCA_CHECK_INPUT_BASE_URL: ${{ steps.select.outputs.base_url }}");
    expect(yaml).toContain('"${LUCA_CHECK_INPUT_BASE_URL}"');
    expect(yaml).not.toContain('extra+=(--base-url "${{ steps.select.outputs.base_url }}")');
  });
});

describe("Luca happy-path CLI gates", () => {
  it("refuses a scheduled run when the enable setting is off", async () => {
    const codePromise = cli(["--check", "daily", "--target", "production"], {
      ...process.env,
      LUCA_CHECK_EVENT: "schedule",
      LUCA_CHECK_ENABLED: "",
    });
    await expect(codePromise).rejects.toThrow(/Scheduled Luca happy-path check is off/);
  });
});

describe("Luca happy-path HTTP checks", () => {
  const whitelistDir = fs.mkdtempSync(path.join(os.tmpdir(), "luca-check-"));
  const whitelistPath = path.join(whitelistDir, "ananda-whitelist.json");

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
      denyNote: "Automated test denial. Luca happy-path check. This is not a real access request.",
      expectedApproverName: "Michael",
      siteId: "ananda",
      whitelistPath,
      adminEmail: "admin@example.com",
      adminPassword: "test-password",
      enabledValue: "false",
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
      const check = new LucaHappyPathCheck(
        {
          ...baseConfig("full"),
          target,
          baseUrl,
          enabledValue: "",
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
      await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked/);
      expect(fetchCalls).toBe(0);
      expect(uiCalls).toBe(0);
      expect(check.calls).toEqual([]);
    }
  );

  it("blocks a full check when LUCA_CHECK_BASE_URL is the production Vercel host", async () => {
    let fetchCalls = 0;
    const config = configFromEnv({
      checkType: "full",
      target: "preview",
      env: {
        LUCA_CHECK_ENABLED: "",
        LUCA_CHECK_BASE_URL: "https://ananda-chatbot-ananda-web-services-projects.vercel.app", // pragma: allowlist secret
        LUCA_CHECK_WHITELIST_FILE: whitelistPath,
        LUCA_CHECK_SITE_ID: "ananda", // pragma: allowlist secret
      },
    });
    const check = new LucaHappyPathCheck(
      config,
      async () => {
        fetchCalls += 1;
        throw new Error("network must not run");
      },
      async () => {
        throw new Error("Playwright must not run");
      }
    );
    await expect(check.run()).rejects.toThrow(/Full check against a non-loopback host is blocked/);
    expect(fetchCalls).toBe(0);
    expect(check.calls).toEqual([]);
  });

  it("allows a full check against http://127.0.0.1:3000 with target local while the enable value is off", async () => {
    const pending = new Map<
      string,
      { requestId: string; requesterEmail: string; requesterName: string; status: string }
    >();
    const check = new LucaHappyPathCheck(
      {
        ...baseConfig("full"),
        target: "local",
        baseUrl: "http://127.0.0.1:3000",
        enabledValue: "",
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
    const check = new LucaHappyPathCheck(baseConfig("daily"), async (url, init) => {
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

  it("full check submits one test request, then denies only that request", async () => {
    const pending = new Map<
      string,
      { requestId: string; requesterEmail: string; requesterName: string; status: string }
    >();
    const posts: string[] = [];

    const check = new LucaHappyPathCheck(baseConfig("full"), async (url, init) => {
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

    const check = new LucaHappyPathCheck(baseConfig("full"), async (url, init) => {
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
    const check = new LucaHappyPathCheck(baseConfig("full"), async (url, init) => {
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
    const check = new LucaHappyPathCheck(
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
