import React from "react";

interface ConversationTitleBarProps {
  convId: string | null;
  title: string | null;
}

export default function ConversationTitleBar({ convId, title }: ConversationTitleBarProps) {
  if (!convId) return null;

  return (
    <div className="lg:hidden bg-white border-b border-gray-200 py-2 mb-4 flex items-center gap-3">
      <h2 className="text-sm font-medium text-gray-700 truncate flex-1">{title || "Untitled Conversation"}</h2>
    </div>
  );
}
