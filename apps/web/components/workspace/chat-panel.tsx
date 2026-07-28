"use client";

import { AlertTriangle, Send } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, EmptyState } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type {
  ChatResponse,
  Conversation,
  ConversationMode,
  Message,
} from "@/lib/contracts";

import { MessageDocument } from "./message-document";
import { ModeBadge } from "./mode-badge";
import { ModeDialog } from "./mode-dialog";

type ChatPanelProps = {
  conversation: Conversation;
  messages: Message[];
  loading: boolean;
  onConversationChange: (conversation: Conversation) => void;
  onMessagesChange: (messages: Message[]) => void;
  onFork: (conversation: Conversation) => void;
};

export function ChatPanel({
  conversation,
  messages,
  loading,
  onConversationChange,
  onMessagesChange,
  onFork,
}: ChatPanelProps) {
  const { t } = useI18n();
  const [content, setContent] = useState("");
  const [pending, setPending] = useState(false);
  const [forkMessage, setForkMessage] = useState<Message | null>(null);
  const [forkPending, setForkPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function sendMessage() {
    const trimmed = content.trim();
    if (!trimmed || pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await api<ChatResponse>(
        `/conversations/${conversation.id}/messages`,
        {
          method: "POST",
          body: JSON.stringify({ content: trimmed }),
        },
      );
      onMessagesChange([
        ...messages,
        response.user_message,
        response.assistant_message,
      ]);
      onConversationChange(response.conversation);
      setContent("");
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught
          : new ApiError(0, "errors.generic.request"),
      );
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void sendMessage();
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void sendMessage();
    }
  }

  async function createFork(mode: ConversationMode) {
    if (!forkMessage) return;
    setForkPending(true);
    setError(null);
    try {
      const child = await api<Conversation>(
        `/conversations/${conversation.id}/fork`,
        {
          method: "POST",
          body: JSON.stringify({
            message_id: forkMessage.id,
            mode,
          }),
        },
      );
      setForkMessage(null);
      onFork(child);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught
          : new ApiError(0, "errors.generic.request"),
      );
    } finally {
      setForkPending(false);
    }
  }

  return (
    <section className="chat-panel" aria-labelledby="chat-title">
      <header className="chat-panel__heading">
        <div>
          <h2 id="chat-title">{t("chat.title")}</h2>
          <p>{conversation.title}</p>
        </div>
        <ModeBadge mode={conversation.mode} />
      </header>
      {conversation.needs_human ? (
        <div className="needs-human" role="status" aria-live="polite">
          <AlertTriangle size={20} aria-hidden />
          <div>
            <strong>{t("chat.needsHuman")}</strong>
            <p>{t("chat.needsHumanDescription")}</p>
          </div>
        </div>
      ) : null}
      {error ? (
        <div className="chat-request-error" role="alert">
          <strong>
            {error.status === 402
              ? t("chat.quotaTitle")
              : t("chat.error")}
          </strong>
          <p>
            {error.status === 402
              ? t("chat.quotaDescription")
              : t(error.messageKey)}
          </p>
        </div>
      ) : null}
      <div className="message-stream" aria-live="polite">
        {loading ? (
          <p role="status">{t("workspace.messagesLoading")}</p>
        ) : messages.length ? (
          messages.map((message) => (
            <MessageDocument
              key={message.id}
              message={message}
              onFork={setForkMessage}
            />
          ))
        ) : (
          <EmptyState
            title={t("chat.empty")}
            description={t("chat.emptyDescription")}
          />
        )}
      </div>
      <form className="chat-composer" onSubmit={submit}>
        <label>
          <span>{t("chat.message")}</span>
          <textarea
            value={content}
            rows={3}
            maxLength={8000}
            placeholder={t("chat.placeholder")}
            disabled={pending || loading}
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={onComposerKeyDown}
          />
        </label>
        <Button
          type="submit"
          pending={pending}
          disabled={loading || !content.trim()}
          icon={<Send size={16} aria-hidden />}
        >
          {pending ? t("chat.sending") : t("chat.send")}
        </Button>
      </form>
      <ModeDialog
        open={forkMessage !== null}
        title={t("fork.title")}
        description={t("fork.description")}
        pending={forkPending}
        onChoose={(mode) => void createFork(mode)}
        onClose={() => setForkMessage(null)}
      />
    </section>
  );
}
