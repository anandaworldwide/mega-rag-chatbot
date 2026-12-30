import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import Login, { getServerSideProps } from "@/pages/login";
import { SiteConfig } from "@/types/siteConfig";
import { fetchWithAuth } from "@/utils/client/tokenManager";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import type { GetServerSidePropsContext } from "next";

const mockRouterQuery: Record<string, string | string[] | undefined> = {};

jest.mock("next/router", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    isReady: true,
    query: mockRouterQuery,
    pathname: "/login",
  }),
}));

jest.mock("@/components/AuthLayout", () => ({
  __esModule: true,
  default: ({ children, belowCard }: { children: React.ReactNode; belowCard?: React.ReactNode }) => (
    <div data-testid="auth-layout">
      {children}
      {belowCard}
    </div>
  ),
}));

jest.mock("@/components/AdminApproverSelector", () => {
  function MockAdminApproverSelector({
    onError,
    siteConfig,
  }: {
    onError?: (error: string) => void;
    siteConfig?: { siteId?: string; loginHelp?: { showContactUs?: boolean } } | null;
  }) {
    React.useEffect(() => {
      onError?.("Failed to fetch admin approvers");
    }, [onError]);
    return (
      <div data-testid="admin-approver-selector">
        <p>
          <span>Failed to fetch admin approvers</span>
          {siteConfig?.loginHelp?.showContactUs && (
            <>
              {" "}
              <a href="/contact">Contact us</a>
            </>
          )}
        </p>
      </div>
    );
  }
  return {
    __esModule: true,
    default: MockAdminApproverSelector,
  };
});

jest.mock("@/components/FeedbackModal", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/utils/client/tokenManager", () => ({
  fetchWithAuth: jest.fn(),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfig: jest.fn(),
}));

const mockLoadSiteConfig = loadSiteConfig as jest.MockedFunction<typeof loadSiteConfig>;
const mockSsrContext = {
  req: {},
  res: {},
  query: {},
  params: {},
  resolvedUrl: "/login",
} as GetServerSidePropsContext;

const mockSiteConfig: SiteConfig = {
  siteId: "ananda",
  shortname: "Luca",
  name: "Luca, The Ananda Devotee Chatbot",
  tagline: "Explore, Discover, Learn",
  greeting: "Greetings! I'm Luca.",
  emailGreeting: "Greetings!",
  welcome_popup_heading: "Welcome, Gurubhai!",
  other_visitors_reference: "your Gurubhais",
  chatPlaceholder: "How can I meditate more deeply?",
  allowedFrontEndDomains: ["localhost:3000"],
  parent_site_url: "https://www.ananda.org",
  parent_site_name: "Ananda",
  help_url: "",
  help_text: "Help",
  collectionConfig: {},
  includedLibraries: ["Ananda Library"],
  libraryMappings: {},
  enableSuggestedQueries: true,
  enableMediaTypeSelection: true,
  enableAuthorSelection: true,
  requireLogin: true,
  allowTemporarySessions: true,
  allowAllAnswersPage: true,
  loginImage: null,
  header: { logo: "ananda-logo.png", navItems: [] },
  footer: { links: [] },
  queriesPerUserPerDay: 200,
  showSourceContent: true,
  showVoting: true,
  loginHelp: {
    accessInfo: {
      prompt: "Any Ananda devotee can get access to Luca.", // pragma: allowlist secret
      actionLabel: "Who can use Luca?",
      title: "Who can use Luca?",
      paragraphs: [
        "Any Ananda devotee can use Luca if they are a regular participant. That means they've at least come to a Sunday service or a meditation group several times, or have had other recurring participation. Access is at the discretion of the center leaders. You are not required to have taken discipleship to use Luca.", // pragma: allowlist secret
        "To request access, enter your email address on this page. If your email isn't recognized yet, you'll be asked for your full name and to choose an admin from your region to review your request.",
      ],
    },
    showContactUs: true,
  },
};

describe("Login page Voice Control accessibility", () => {
  beforeEach(() => {
    Object.keys(mockRouterQuery).forEach((key) => {
      delete mockRouterQuery[key];
    });
  });

  it("exposes a named email field that Voice Control can target", () => {
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    const emailInput = screen.getByRole("textbox", { name: "Email Address" });
    expect(emailInput).toBeInTheDocument();
    expect(emailInput).toHaveAttribute("id", "email-input");
    expect(emailInput).toHaveAttribute("name", "email");
    expect(emailInput).toHaveAttribute("type", "email");
    expect(emailInput).toHaveAttribute("autocomplete", "username");
    expect(emailInput).toHaveAttribute("aria-labelledby", "email-input-label");
    expect(document.getElementById("email-input-label")).toHaveAttribute("for", "email-input");
  });

  it("hides the decorative mail icon from assistive technology", () => {
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    const mailIcon = screen.getByText("mail");
    expect(mailIcon).toHaveAttribute("aria-hidden", "true");
  });
});

describe("Login page email query prefill", () => {
  beforeEach(() => {
    Object.keys(mockRouterQuery).forEach((key) => {
      delete mockRouterQuery[key];
    });
    jest.mocked(fetchWithAuth).mockReset();
  });

  it("prefills a valid email from the query string", () => {
    mockRouterQuery.email = "user@example.com";
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);
    expect(screen.getByRole("textbox", { name: "Email Address" })).toHaveValue("user@example.com");
  });

  it("does not prefill an unsafe email query value", () => {
    mockRouterQuery.email = "not-an-email";
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);
    expect(screen.getByRole("textbox", { name: "Email Address" })).toHaveValue("");
  });
});

describe("Login page iOS/password-manager autofill", () => {
  beforeEach(() => {
    Object.keys(mockRouterQuery).forEach((key) => {
      delete mockRouterQuery[key];
    });
    jest.mocked(fetchWithAuth).mockReset();
  });

  it("uses username autocomplete on the email field while keeping type=email", () => {
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    const emailInput = screen.getByRole("textbox", { name: "Email Address" });
    expect(emailInput).toHaveAttribute("id", "email-input");
    expect(emailInput).toHaveAttribute("autocomplete", "username");
    expect(emailInput).toHaveAttribute("type", "email");
  });

  it("pairs the password field with a username-autocomplete input carrying the entered email", async () => {
    jest.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: async () => ({ hasPassword: true }),
    } as Response);

    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    const emailInput = screen.getByRole("textbox", { name: "Email Address" });
    fireEvent.change(emailInput, { target: { value: "user@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const passwordInput = await waitFor(() => screen.getByLabelText("Password"));
    expect(passwordInput).toHaveAttribute("autocomplete", "current-password");

    const usernameInput = document.querySelector('input[name="username"][autocomplete="username"]');
    expect(usernameInput).toBeInTheDocument();
    expect(usernameInput).toHaveAttribute("type", "email");
    expect(usernameInput).toHaveValue("user@example.com");
  });
});

describe("Login page access-request form", () => {
  beforeEach(() => {
    Object.keys(mockRouterQuery).forEach((key) => {
      delete mockRouterQuery[key];
    });
    jest.mocked(fetchWithAuth).mockReset();
  });

  it("shows Failed to fetch admin approvers only once", async () => {
    jest
      .mocked(fetchWithAuth)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ hasPassword: false }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ next: "request-approval" }),
      } as Response);

    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    fireEvent.change(screen.getByRole("textbox", { name: "Email Address" }), {
      target: { value: "new.person@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const messages = await waitFor(() => screen.getAllByText("Failed to fetch admin approvers"));
    expect(messages).toHaveLength(1);
    const contactLinks = screen.getAllByRole("link", { name: "Contact us" });
    expect(contactLinks.length).toBeGreaterThan(0);
    contactLinks.forEach((link) => {
      expect(link).toHaveAttribute("href", "/contact");
    });
    expect(screen.getByText(/Having trouble\?/)).toBeInTheDocument();
    const errorBlock = screen.getByTestId("admin-approver-selector");
    expect(within(errorBlock).getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
  });
});

describe("/login - Server-Side Rendering", () => {
  const originalContactEmail = process.env.CONTACT_EMAIL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CONTACT_EMAIL = "support@example.com";
  });

  afterEach(() => {
    process.env.CONTACT_EMAIL = originalContactEmail;
  });

  it("should allow access when requireLogin is true", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      ...mockSiteConfig,
      requireLogin: true,
    });

    const result = await getServerSideProps(mockSsrContext);

    expect(result).toEqual({
      props: {
        contactEmail: "support@example.com",
      },
    });
  });

  it("does not return the wiki library in page props for a visitor without wiki access", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      ...mockSiteConfig,
      requireLogin: true,
      includedLibraries: ["Ananda Library", "Ananda Family Wiki"],
    });

    const result = await getServerSideProps(mockSsrContext);

    expect(result).toEqual({
      props: {
        contactEmail: "support@example.com",
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/Ananda Family Wiki/);
    expect(result).not.toHaveProperty("props.siteConfig");
  });

  it("should return 404 when requireLogin is false", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      ...mockSiteConfig,
      siteId: "crystal",
      requireLogin: false,
    });

    const result = await getServerSideProps(mockSsrContext);

    expect(result).toEqual({
      notFound: true,
    });
  });

  it("should return 404 when requireLogin is undefined", async () => {
    mockLoadSiteConfig.mockResolvedValue({
      ...mockSiteConfig,
      requireLogin: undefined,
    } as SiteConfig);

    const result = await getServerSideProps(mockSsrContext);

    expect(result).toEqual({
      notFound: true,
    });
  });
});

const jairamSiteConfig: SiteConfig = {
  ...mockSiteConfig,
  siteId: "jairam",
  shortname: "Free Joe Hunt Chatbot",
  name: "The Free Joe Hunt Chatbot",
  tagline: "Uncover the Truth. Explore Joe Hunt's Fight for Justice.",
  loginHelp: undefined,
};

const siteConfigWithoutLoginHelp: SiteConfig = {
  ...mockSiteConfig,
  loginHelp: undefined,
};

function getWhoCanUseLine(container: HTMLElement) {
  return Array.from(container.querySelectorAll("p")).find(
    (node) => node.textContent === "Any Ananda devotee can get access to Luca. Who can use Luca?"
  );
}

describe("Login page sign-in access information", () => {
  beforeEach(() => {
    jest.mocked(fetchWithAuth).mockReset();
  });

  it("shows the access line under the tagline on the email step when loginHelp is set", () => {
    const { container } = render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    expect(screen.getByText("Explore, Discover, Learn")).toBeInTheDocument();
    expect(getWhoCanUseLine(container)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Who can use Luca?" })).toBeInTheDocument();
  });

  it("opens a pop-up with the approved access text", async () => {
    const user = userEvent.setup();
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Who can use Luca?" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("Who can use Luca?");
    expect(screen.getByRole("heading", { name: "Who can use Luca?" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Any Ananda devotee can use Luca if they are a regular participant. That means they've at least come to a Sunday service or a meditation group several times, or have had other recurring participation. Access is at the discretion of the center leaders. You are not required to have taken discipleship to use Luca." // pragma: allowlist secret
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "To request access, enter your email address on this page. If your email isn't recognized yet, you'll be asked for your full name and to choose an admin from your region to review your request."
      )
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
  });

  it("closes the pop-up with the Close button and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    const trigger = screen.getByRole("button", { name: "Who can use Luca?" });
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByText("Close"));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("closes the pop-up with the Escape key", async () => {
    const user = userEvent.setup();
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    await user.click(screen.getByRole("button", { name: "Who can use Luca?" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes the pop-up with a click outside the dialog", async () => {
    const user = userEvent.setup();
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    await user.click(screen.getByRole("button", { name: "Who can use Luca?" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByTestId("login-access-info-backdrop"));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not show the line, pop-up, or Contact us links for jairam", async () => {
    const user = userEvent.setup();
    const { container } = render(<Login siteConfig={jairamSiteConfig} contactEmail="support@example.com" />);

    expect(getWhoCanUseLine(container)).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Who can use Luca?" })).not.toBeInTheDocument();
    expect(screen.queryByText("Any Ananda devotee can get access to Luca.")).not.toBeInTheDocument();
    expect(screen.queryByText(/Having trouble\?/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Contact us" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not show the access line or Contact us links when loginHelp is absent", () => {
    const { container } = render(<Login siteConfig={siteConfigWithoutLoginHelp} contactEmail="support@example.com" />);

    expect(getWhoCanUseLine(container)).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Who can use Luca?" })).not.toBeInTheDocument();
    expect(screen.queryByText("Any Ananda devotee can get access to Luca.")).not.toBeInTheDocument(); // pragma: allowlist secret
    expect(screen.queryByText(/Having trouble\?/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Contact us" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows Having trouble? Contact us next to Open Source Project on every sign-in step when loginHelp is set", async () => {
    jest.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: async () => ({ hasPassword: true }),
    } as Response);

    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    expect(screen.getByText(/Having trouble\?/)).toBeInTheDocument();
    const emailStepContact = screen.getByRole("link", { name: "Contact us" });
    expect(emailStepContact).toHaveAttribute("href", "/contact");
    expect(screen.getByRole("link", { name: "Open Source Project" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Email Address" }), {
      target: { value: "user@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => screen.getByLabelText("Password"));

    expect(screen.getByText(/Having trouble\?/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
  });

  it("adds a Contact us link to /contact next to a sign-in error", async () => {
    const user = userEvent.setup();
    render(<Login siteConfig={mockSiteConfig} contactEmail="support@example.com" />);

    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByText("Email cannot be empty")).toBeInTheDocument();
    const contactLinks = screen.getAllByRole("link", { name: "Contact us" });
    expect(contactLinks.length).toBeGreaterThan(1);
    contactLinks.forEach((link) => {
      expect(link).toHaveAttribute("href", "/contact");
    });
  });
});
