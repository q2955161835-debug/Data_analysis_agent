import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Conversation, Message } from "@/lib/contracts";
import { renderWithProviders } from "@/tests/render-with-providers";

import { ChatPanel } from "./chat-panel";

const CONVERSATION: Conversation = {
  id: 3,
  project_id: 7,
  mode: "service",
  state: "greeting",
  title: "Discovery",
  needs_human: false,
  parent_conversation_id: null,
  fork_message_id: null,
};

const ASSISTANT_MESSAGE: Message = {
  id: 22,
  role: "assistant",
  content: "What outcome do you need?",
  meta: "{}",
  created_at: "2026-07-28T10:00:00Z",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ChatHarness({
  initialConversation = CONVERSATION,
  initialMessages = [],
  onFork = () => {},
}: {
  initialConversation?: Conversation;
  initialMessages?: Message[];
  onFork?: (conversation: Conversation) => void;
}) {
  const [conversation, setConversation] = useState(initialConversation);
  const [messages, setMessages] = useState(initialMessages);
  return (
    <ChatPanel
      conversation={conversation}
      messages={messages}
      loading={false}
      onConversationChange={setConversation}
      onMessagesChange={setMessages}
      onFork={onFork}
    />
  );
}

beforeEach(() => {
  localStorage.setItem("language", "zh-CN");
});

describe("ChatPanel", () => {
  it("sends with Enter, disables the composer while waiting, and appends the response", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderWithProviders(<ChatHarness />);

    const composer = await screen.findByRole("textbox", { name: "消息" });
    await user.type(composer, "Analyze this{Enter}");
    expect(composer).toBeDisabled();
    expect(screen.getByRole("button", { name: "正在发送…" })).toBeDisabled();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8000/api/conversations/3/messages");
    expect(JSON.parse(String(init.body))).toEqual({ content: "Analyze this" });

    resolveFetch(
      jsonResponse({
        user_message: {
          id: 30,
          role: "user",
          content: "Analyze this",
          meta: "{}",
          created_at: "2026-07-28T10:01:00Z",
        },
        assistant_message: {
          id: 31,
          role: "assistant",
          content: "I will clarify the variables first.",
          meta: "{}",
          created_at: "2026-07-28T10:01:01Z",
        },
        conversation: { ...CONVERSATION, state: "clarify" },
      }),
    );

    expect(
      await screen.findByText("I will clarify the variables first."),
    ).toBeVisible();
    expect(composer).toBeEnabled();
    expect(composer).toHaveValue("");
  });

  it("shows a localized quota explanation for 402", async () => {
    localStorage.setItem("language", "en");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ detail: "本月配额不足" }, 402),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ChatHarness />);

    const composer = await screen.findByRole("textbox", { name: "Message" });
    await user.type(composer, "Continue{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Monthly quota exceeded");
    expect(alert).toHaveTextContent(/review your plan or wait/i);
  });

  it("shows needs-human guidance and forks from the exact message in either mode", async () => {
    const child: Conversation = {
      ...CONVERSATION,
      id: 9,
      mode: "pro",
      title: "Branch·Discovery",
      parent_conversation_id: 3,
      fork_message_id: 22,
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(child, 201));
    vi.stubGlobal("fetch", fetchMock);
    const onFork = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <ChatHarness
        initialConversation={{ ...CONVERSATION, needs_human: true }}
        initialMessages={[ASSISTANT_MESSAGE]}
        onFork={onFork}
      />,
    );

    expect(await screen.findByText("需要人工确认")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "从这条消息创建分支" }),
    );
    const dialog = screen.getByRole("dialog", { name: "创建会话分支" });
    expect(
      within(dialog).getByRole("button", { name: /客服模式/ }),
    ).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: /专业模式/ }),
    );

    await waitFor(() => expect(onFork).toHaveBeenCalledWith(child));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8000/api/conversations/3/fork");
    expect(JSON.parse(String(init.body))).toEqual({
      message_id: 22,
      mode: "pro",
    });
  });
});
