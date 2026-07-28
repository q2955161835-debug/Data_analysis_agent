import { act, screen, waitFor, within } from "@testing-library/react";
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

const CONVERSATION_B: Conversation = {
  ...CONVERSATION,
  id: 4,
  title: "Validation",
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

function ForkSwitchHarness({ initialMessages }: { initialMessages: Message[] }) {
  const [conversation, setConversation] = useState(CONVERSATION);
  const [messages, setMessages] = useState(initialMessages);
  return (
    <ChatPanel
      conversation={conversation}
      messages={messages}
      loading={false}
      onConversationChange={setConversation}
      onMessagesChange={setMessages}
      onFork={(child) => {
        setMessages([]);
        setConversation(child);
      }}
    />
  );
}

function SwitchingChatHarness({
  onMessagesChange = () => {},
  onConversationChange = () => {},
  onFork = () => {},
  messagesA = [],
}: {
  onMessagesChange?: (messages: Message[]) => void;
  onConversationChange?: (conversation: Conversation) => void;
  onFork?: (conversation: Conversation) => void;
  messagesA?: Message[];
}) {
  const [conversation, setConversation] = useState(CONVERSATION);
  return (
    <>
      <button type="button" onClick={() => setConversation(CONVERSATION_B)}>
        Switch to B
      </button>
      <ChatPanel
        conversation={conversation}
        messages={conversation.id === CONVERSATION.id ? messagesA : []}
        loading={false}
        onConversationChange={onConversationChange}
        onMessagesChange={onMessagesChange}
        onFork={onFork}
      />
    </>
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

  it("traps fork-dialog focus and restores the exact message opener on close and success", async () => {
    const secondMessage: Message = {
      ...ASSISTANT_MESSAGE,
      id: 23,
      content: "Use the second result.",
      created_at: "2026-07-28T10:01:00Z",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            ...CONVERSATION,
            id: 9,
            mode: "pro",
            parent_conversation_id: 3,
            fork_message_id: 23,
          },
          201,
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ChatHarness initialMessages={[ASSISTANT_MESSAGE, secondMessage]} />,
    );

    const openers = await screen.findAllByRole("button", {
      name: "从这条消息创建分支",
    });
    const secondOpener = openers[1];
    await user.click(secondOpener);

    let dialog = screen.getByRole("dialog", { name: "创建会话分支" });
    const firstChoice = within(dialog).getByRole("button", {
      name: /客服模式/,
    });
    const lastChoice = within(dialog).getByRole("button", {
      name: /专业模式/,
    });
    expect(firstChoice).toHaveFocus();
    lastChoice.focus();
    await user.tab();
    expect(within(dialog).getByRole("button", { name: "关闭" })).toHaveFocus();
    await user.tab();
    expect(firstChoice).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(secondOpener).toHaveFocus();

    await user.click(secondOpener);
    dialog = screen.getByRole("dialog", { name: "创建会话分支" });
    await user.click(
      within(dialog).getByRole("button", { name: /专业模式/ }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(secondOpener).toHaveFocus();
  });

  it("focuses the child chat context when a successful fork removes its message opener", async () => {
    const child: Conversation = {
      ...CONVERSATION,
      id: 9,
      mode: "pro",
      title: "Branch·Discovery",
      parent_conversation_id: 3,
      fork_message_id: 22,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(child, 201)),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ForkSwitchHarness initialMessages={[ASSISTANT_MESSAGE]} />,
    );

    const opener = await screen.findByRole("button", {
      name: "从这条消息创建分支",
    });
    await user.click(opener);
    await user.click(
      within(
        screen.getByRole("dialog", { name: "创建会话分支" }),
      ).getByRole("button", { name: /专业模式/ }),
    );

    expect(await screen.findByText("Branch·Discovery")).toBeVisible();
    expect(opener.isConnected).toBe(false);
    expect(
      screen.getByRole("heading", { name: "分析对话" }),
    ).toHaveFocus();
    expect(document.body).not.toHaveFocus();
  });

  it("does not apply conversation A send success after switching to B", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onMessagesChange = vi.fn();
    const onConversationChange = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <SwitchingChatHarness
        onMessagesChange={onMessagesChange}
        onConversationChange={onConversationChange}
      />,
    );

    await user.type(
      await screen.findByRole("textbox", { name: "消息" }),
      "Analyze A{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "Switch to B" }));
    expect(screen.getByText("Validation")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "消息" })).toHaveValue("");

    await act(async () => {
      resolveFetch(
        jsonResponse({
          user_message: {
            id: 30,
            role: "user",
            content: "Analyze A",
            meta: "{}",
            created_at: "2026-07-28T10:01:00Z",
          },
          assistant_message: {
            id: 31,
            role: "assistant",
            content: "Stale A result",
            meta: "{}",
            created_at: "2026-07-28T10:01:01Z",
          },
          conversation: { ...CONVERSATION, state: "clarify" },
        }),
      );
      await Promise.resolve();
    });

    expect(onMessagesChange).not.toHaveBeenCalled();
    expect(onConversationChange).not.toHaveBeenCalled();
    expect(screen.queryByText("Stale A result")).not.toBeInTheDocument();
  });

  it("does not show conversation A send failure after switching to B", async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<SwitchingChatHarness />);

    await user.type(
      await screen.findByRole("textbox", { name: "消息" }),
      "Continue A{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "Switch to B" }));

    await act(async () => {
      resolveFetch(jsonResponse({ detail: "本月配额不足" }, 402));
      await Promise.resolve();
    });

    expect(screen.getByText("Validation")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "消息" })).toHaveValue("");
  });

  it("clears A messages, draft, and error as soon as B becomes current", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ detail: "本月配额不足" }, 402),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <SwitchingChatHarness messagesA={[ASSISTANT_MESSAGE]} />,
    );

    const composer = await screen.findByRole("textbox", { name: "消息" });
    await user.type(composer, "A draft{Enter}");
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByText("What outcome do you need?")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Switch to B" }));

    expect(screen.getByText("Validation")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("What outcome do you need?")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "消息" })).toHaveValue("");
  });

  it("announces fork pending and ignores its completion after switching to B", async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
      ),
    );
    const onFork = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <SwitchingChatHarness
        messagesA={[ASSISTANT_MESSAGE]}
        onFork={onFork}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: "从这条消息创建分支" }),
    );
    const dialog = screen.getByRole("dialog", { name: "创建会话分支" });
    await user.click(
      within(dialog).getByRole("button", { name: /专业模式/ }),
    );

    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "正在创建分支…",
    );

    await user.click(screen.getByRole("button", { name: "Switch to B" }));
    await act(async () => {
      resolveFetch(
        jsonResponse(
          {
            ...CONVERSATION,
            id: 9,
            mode: "pro",
            parent_conversation_id: 3,
            fork_message_id: 22,
          },
          201,
        ),
      );
      await Promise.resolve();
    });

    expect(onFork).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Validation")).toBeVisible();
  });
});
