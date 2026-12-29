import React from "react";
import { render, screen } from "@testing-library/react";
import ChatHistorySidebar from "@/components/ChatHistorySidebar";

const mockFetchStarredConversations = jest.fn();
const mockStarConversation = jest.fn();
const mockUnstarConversation = jest.fn();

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

jest.mock("@/components/StarButton", () => {
  return jest.fn(({ convId, isStarred }: { convId: string; isStarred: boolean }) => (
    <button data-testid="star-button" data-conv-id={convId} data-is-starred={String(isStarred)}>
      star
    </button>
  ));
});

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
      isStarred: false,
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
  starConversation: mockStarConversation,
  unstarConversation: mockUnstarConversation,
  starredConversations: [],
  starredHasMore: false,
  starredLoading: false,
  fetchStarredConversations: mockFetchStarredConversations,
  refetchStarred: jest.fn(),
  loadMoreStarred: jest.fn(),
};

describe("ChatHistorySidebar starring switch", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseChatHistory.mockReturnValue(historyState as ReturnType<typeof useChatHistory>);
  });

  it("shows star UI when starring is on", () => {
    render(<ChatHistorySidebar isOpen={true} enableConversationStarring={true} />);

    expect(screen.getByTestId("star-button")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /all chats|starred only/i })).toBeInTheDocument();
  });

  it("hides star UI and does not fetch starred conversations when starring is off", () => {
    render(<ChatHistorySidebar isOpen={true} enableConversationStarring={false} />);

    expect(screen.queryByTestId("star-button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /all chats|starred only/i })).not.toBeInTheDocument();
    expect(mockFetchStarredConversations).not.toHaveBeenCalled();
    expect(mockStarConversation).not.toHaveBeenCalled();
    expect(mockUnstarConversation).not.toHaveBeenCalled();
  });

  it("passes the starring switch to useChatHistory", () => {
    render(<ChatHistorySidebar isOpen={true} enableConversationStarring={false} />);
    expect(mockUseChatHistory).toHaveBeenCalledWith(10, true, false);

    mockUseChatHistory.mockClear();
    render(<ChatHistorySidebar isOpen={true} enableConversationStarring={true} />);
    expect(mockUseChatHistory).toHaveBeenCalledWith(10, true, true);
  });
});
