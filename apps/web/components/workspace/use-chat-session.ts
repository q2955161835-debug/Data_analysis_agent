"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { ApiError, api } from "@/lib/api";
import type {
  ChatResponse,
  Conversation,
  ConversationMode,
  Message,
} from "@/lib/contracts";

type ChatSessionState = {
  conversationId: number;
  content: string;
  pending: boolean;
  error: ApiError | null;
  forkMessage: Message | null;
  forkPending: boolean;
};

function emptyState(conversationId: number): ChatSessionState {
  return {
    conversationId,
    content: "",
    pending: false,
    error: null,
    forkMessage: null,
    forkPending: false,
  };
}

function normalizedError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError(0, "errors.generic.request");
}

export function useChatSession({
  conversation,
  messages,
  onConversationChange,
  onMessagesChange,
  onFork,
}: {
  conversation: Conversation;
  messages: Message[];
  onConversationChange: (conversation: Conversation) => void;
  onMessagesChange: (messages: Message[]) => void;
  onFork: (conversation: Conversation) => void;
}) {
  const [state, setState] = useState(() => emptyState(conversation.id));
  const activeConversationId = useRef(conversation.id);
  const sendVersion = useRef(0);
  const forkVersion = useRef(0);
  const current =
    state.conversationId === conversation.id
      ? state
      : emptyState(conversation.id);

  useLayoutEffect(() => {
    if (activeConversationId.current !== conversation.id) {
      activeConversationId.current = conversation.id;
      sendVersion.current += 1;
      forkVersion.current += 1;
      setState(emptyState(conversation.id));
    }
  }, [conversation.id]);

  function update(patch: Partial<ChatSessionState>) {
    setState((existing) => ({
      ...(existing.conversationId === conversation.id
        ? existing
        : emptyState(conversation.id)),
      ...patch,
    }));
  }

  function sendIsCurrent(conversationId: number, version: number): boolean {
    return (
      activeConversationId.current === conversationId &&
      sendVersion.current === version
    );
  }

  async function sendMessage() {
    const content = current.content.trim();
    if (!content || current.pending) return;
    const conversationId = conversation.id;
    const version = ++sendVersion.current;
    update({ pending: true, error: null });
    try {
      const response = await api<ChatResponse>(
        `/conversations/${conversationId}/messages`,
        {
          method: "POST",
          body: JSON.stringify({ content }),
        },
      );
      if (!sendIsCurrent(conversationId, version)) return;
      onMessagesChange([
        ...messages,
        response.user_message,
        response.assistant_message,
      ]);
      onConversationChange(response.conversation);
      update({ content: "" });
    } catch (error) {
      if (!sendIsCurrent(conversationId, version)) return;
      update({ error: normalizedError(error) });
    } finally {
      if (sendIsCurrent(conversationId, version)) {
        update({ pending: false });
      }
    }
  }

  function forkIsCurrent(conversationId: number, version: number): boolean {
    return (
      activeConversationId.current === conversationId &&
      forkVersion.current === version
    );
  }

  async function createFork(mode: ConversationMode) {
    if (!current.forkMessage || current.forkPending) return;
    const conversationId = conversation.id;
    const messageId = current.forkMessage.id;
    const version = ++forkVersion.current;
    update({ forkPending: true, error: null });
    try {
      const child = await api<Conversation>(
        `/conversations/${conversationId}/fork`,
        {
          method: "POST",
          body: JSON.stringify({ message_id: messageId, mode }),
        },
      );
      if (!forkIsCurrent(conversationId, version)) return;
      update({ forkMessage: null });
      onFork(child);
    } catch (error) {
      if (!forkIsCurrent(conversationId, version)) return;
      update({ error: normalizedError(error) });
    } finally {
      if (forkIsCurrent(conversationId, version)) {
        update({ forkPending: false });
      }
    }
  }

  return {
    ...current,
    setContent: (content: string) => update({ content }),
    setForkMessage: (forkMessage: Message | null) => update({ forkMessage }),
    sendMessage,
    createFork,
  };
}
