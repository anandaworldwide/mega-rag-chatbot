import React from "react";
import { render, screen } from "@testing-library/react";
import ChatHistorySidebar from "@/components/ChatHistorySidebar";

jest.mock("next/router", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    query: {},
    asPath: "/",
  }),
}));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

jest.mock("@/utils/client/analytics", () => ({
  logEvent: jest.fn(),
}));

jest.mock("@/utils/client/tokenManager", () => ({
  initializeTokenManager: jest.fn().mockResolvedValue(undefined),
  isAuthenticated: jest.fn().mockReturnValue(false),
}));

jest.mock("@/hooks/useChatHistory", () => ({
  useChatHistory: jest.fn(),
}));

jest.mock("@/components/ConversationMenu", () => ({
  __esModule: true,
  default: () => <div data-testid="conversation-menu" />,
}));

jest.mock("@/components/RenameConversationModal", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/components/DeleteConversationModal", () => ({
  __esModule: true,
  default: () => null,
}));

import { useChatHistory } from "@/hooks/useChatHistory";

const mockUseChatHistory = useChatHistory as jest.MockedFunction<typeof useChatHistory>;

const historyState = {
  loading: false,
  error: null,
  conversations: [
    {
      convId: "conv-1",
      title: "First chat",
      lastMessage: { id: "msg-1", question: "Hello", answer: "Hi", timestamp: { seconds: 1 }, collection: "all" },
      messageCount: 1,
    },
  ],
  hasMore: false,
  fetchConversations: jest.fn(),
  refetch: jest.fn(),
  loadMore: jest.fn(),
  addNewConversation: jest.fn(),
  updateConversationTitle: jest.fn(),
  renameConversation: jest.fn(),
  deleteConversation: jest.fn(),
};

describe("ChatHistorySidebar", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseChatHistory.mockReturnValue(historyState as ReturnType<typeof useChatHistory>);
  });

  it("renders conversation titles without a star control", () => {
    render(<ChatHistorySidebar isOpen={true} />);

    expect(screen.getByText("First chat")).toBeInTheDocument();
    expect(screen.queryByTestId("star-button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^star conversation$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^unstar conversation$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /all chats|starred only/i })).not.toBeInTheDocument();
    expect(screen.queryByText("★")).not.toBeInTheDocument();
    expect(screen.queryByText("☆")).not.toBeInTheDocument();
  });

  it("calls useChatHistory without a starring switch", () => {
    render(<ChatHistorySidebar isOpen={true} />);
    expect(mockUseChatHistory).toHaveBeenCalledWith(10, true);
  });
});
