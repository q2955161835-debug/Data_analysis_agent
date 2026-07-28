import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Conversation, Message } from "@/lib/contracts";
import { renderWithProviders } from "@/tests/render-with-providers";

import { WorkspaceLayout } from "./workspace-layout";

const CONVERSATION_A: Conversation = {
  id: 1,
  project_id: 7,
  mode: "service",
  state: "greeting",
  title: "Conversation A",
  needs_human: false,
  parent_conversation_id: null,
  fork_message_id: null,
};

const CONVERSATION_B: Conversation = {
  ...CONVERSATION_A,
  id: 2,
  title: "Conversation B",
};

const MESSAGE_A: Message = {
  id: 10,
  role: "assistant",
  content: "A-only evidence",
  meta: "{}",
  created_at: "2026-07-28T10:00:00Z",
};

beforeEach(() => {
  localStorage.setItem("language", "en");
});

describe("WorkspaceLayout message ownership", () => {
  it("does not render messages whose conversationId differs from the selected conversation", async () => {
    renderWithProviders(
      <WorkspaceLayout
        data={{
          user: {
            id: 4,
            email: "analyst@example.com",
            display_name: "Analyst",
            plan_code: "pro",
          },
          usage: {
            plan_code: "pro",
            llm_tokens_used: 1,
            llm_tokens_budget: 10,
            sandbox_seconds_used: 2,
            sandbox_seconds_budget: 20,
          },
          project: {
            id: 7,
            name: "Project",
            business_line: "survey",
            status: "active",
          },
          conversations: [CONVERSATION_A, CONVERSATION_B],
        }}
        selectedId={2}
        selectedConversation={CONVERSATION_B}
        messagesConversationId={1}
        messages={[MESSAGE_A]}
        messagesLoading={false}
        messageError={null}
        actionError={null}
        modeOpen={false}
        createPending={false}
        onSelect={vi.fn()}
        onMessagesChange={vi.fn()}
        onConversationChange={vi.fn()}
        onFork={vi.fn()}
        onOpenMode={vi.fn()}
        onCloseMode={vi.fn()}
        onCreate={vi.fn()}
      />,
    );

    expect(
      await screen.findByRole("region", { name: "Analysis conversation" }),
    ).toHaveTextContent("Conversation B");
    expect(screen.queryAllByText("A-only evidence")).toHaveLength(0);
    expect(screen.getByText("No real events yet")).toBeVisible();
  });
});
