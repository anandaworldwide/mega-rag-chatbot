/**
 * @jest-environment jsdom
 */

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { GetServerSidePropsContext } from "next";
import MagicLoginPage, { getServerSideProps } from "@/pages/magic-login";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import { logEvent } from "@/utils/client/analytics";
import { SiteConfig } from "@/types/siteConfig";

const mockReplace = jest.fn();
const mockRouter = {
  isReady: true,
  query: {} as Record<string, string | string[] | undefined>,
  replace: mockReplace,
  push: jest.fn(),
  pathname: "/magic-login",
  asPath: "/magic-login",
};

jest.mock("next/router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("@/components/AuthLayout", () => ({
  __esModule: true,
  default: ({ children, title }: { children: React.ReactNode; title?: string }) => (
    <div data-testid="auth-layout" data-title={title}>
      {children}
    </div>
  ),
}));

jest.mock("@/utils/client/analytics", () => ({
  logEvent: jest.fn(),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfig: jest.fn(),
}));

jest.mock("@/utils/client/tokenManager", () => ({
  initializeTokenManager: jest.fn().mockResolvedValue("token"),
}));

const mockLogEvent = logEvent as jest.MockedFunction<typeof logEvent>;
const mockLoadSiteConfig = loadSiteConfig as jest.MockedFunction<typeof loadSiteConfig>;

const mockSiteConfig = {
  siteId: "test-site",
  shortname: "Test",
  name: "Test Site",
  requireLogin: true,
  loginImage: null,
} as SiteConfig;

const IOS_INAPP_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

function renderPage() {
  return render(<MagicLoginPage siteConfig={mockSiteConfig} />);
}

function expectResultEvent(status: string, uaClass: string) {
  expect(mockLogEvent).toHaveBeenCalledWith("magic_login_result", "Auth", status, undefined, {
    status,
    ua_class: uaClass,
  });
}

describe("Magic login page", () => {
  const originalFetch = global.fetch;
  let userAgentSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRouter.isReady = true;
    mockRouter.query = {};
    mockReplace.mockReset();
    global.fetch = jest.fn();
    userAgentSpy = jest.spyOn(window.navigator, "userAgent", "get").mockReturnValue(IOS_INAPP_UA);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    userAgentSpy.mockRestore();
  });

  it("does not consume the token on load and shows a confirm screen", async () => {
    mockRouter.query = { token: "login-token", email: "user@example.com" };
    renderPage();

    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(
      screen.getByText((_, element) => {
        return (
          element?.tagName === "P" &&
          (element.textContent || "").includes("Confirm that you want to sign in as user@example.com")
        );
      })
    ).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("keeps the token unused across an in-app then Safari remount", async () => {
    mockRouter.query = { token: "login-token", email: "user@example.com" };
    const first = renderPage();
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
    first.unmount();

    renderPage();
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("POSTs the token in the body on confirm and logs success", async () => {
    mockRouter.query = { token: "login-token", email: "user@example.com", redirect: "/settings" };
    jest.mocked(global.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ message: "ok" }),
    } as Response);

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
    expect(global.fetch).toHaveBeenCalledWith("/api/auth/magicLogin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ token: "login-token", email: "user@example.com" }),
    });
    const requestUrl = jest.mocked(global.fetch).mock.calls[0][0];
    expect(String(requestUrl)).not.toMatch(/token=/);

    await waitFor(() => {
      expectResultEvent("success", "ios_inapp");
    });
    expect(await screen.findByText("You're signed in. Redirecting…")).toBeInTheDocument();
  });

  it("maps expired, used, and missing params to recovery and the matching event", async () => {
    mockRouter.query = { token: "login-token", email: "user@example.com" };
    jest.mocked(global.fetch).mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Link expired", errorCode: "EXPIRED" }),
    } as Response);

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("This login link has expired.")).toBeInTheDocument();
    const recovery = screen.getByRole("link", { name: "Request a new login link" });
    expect(recovery).toHaveAttribute("href", "/login?email=user%40example.com");
    expectResultEvent("expired", "ios_inapp");
  });

  it("maps an already-used token to used status and recovery", async () => {
    mockRouter.query = { token: "login-token", email: "user@example.com" };
    jest.mocked(global.fetch).mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Link already used", errorCode: "USED" }),
    } as Response);

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("This login link was already used.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Request a new login link" })).toBeInTheDocument();
    expectResultEvent("used", "ios_inapp");
  });

  it("shows recovery for missing params without calling the API", async () => {
    mockRouter.query = {};
    renderPage();

    expect(await screen.findByText("This login link is missing required information.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Request a new login link" })).toHaveAttribute("href", "/login");
    expect(global.fetch).not.toHaveBeenCalled();
    expectResultEvent("missing_params", "ios_inapp");
  });

  it("does not POST while the router is not ready", async () => {
    mockRouter.isReady = false;
    mockRouter.query = {};
    renderPage();

    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockLogEvent).not.toHaveBeenCalled();
  });
});

describe("/magic-login - Server-Side Rendering", () => {
  const mockContext = {
    req: {},
    res: {},
    query: { token: "login-token", email: "user@example.com" },
    params: {},
    resolvedUrl: "/magic-login",
  } as GetServerSidePropsContext;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("allows access when requireLogin is true and does not return the token", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      name: "Test Site",
      requireLogin: true,
    } as SiteConfig);

    const result = await getServerSideProps(mockContext);

    expect(result).toEqual({ props: {} });
    expect(JSON.stringify(result)).not.toMatch(/login-token/);
  });

  it("returns 404 when requireLogin is false", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      name: "Public Site",
      requireLogin: false,
    } as SiteConfig);

    const result = await getServerSideProps(mockContext);
    expect(result).toEqual({ notFound: true });
  });
});
