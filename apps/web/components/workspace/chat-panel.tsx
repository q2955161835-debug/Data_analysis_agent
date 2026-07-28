"use client";

import { AlertTriangle, Send } from "lucide-react";
import { useRef, type FormEvent, type KeyboardEvent } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, EmptyState } from "@/components/ui";
import type { Conversation, Message } from "@/lib/contracts";

import { MessageDocument } from "./message-document";
import { ModeBadge } from "./mode-badge";
import { ModeDialog } from "./mode-dialog";
import { useChatSession } from "./use-chat-session";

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
  const session = useChatSession({
    conversation,
    messages,
    onConversationChange,
    onMessagesChange,
    onFork,
  });
  const forkOpenerRef = useRef<HTMLButtonElement>(null);
  const chatTitleRef = useRef<HTMLHeadingElement>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    void session.sendMessage();
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void session.sendMessage();
    }
  }

  return (
    <section className="chat-panel" aria-labelledby="chat-title">
      <header className="chat-panel__heading">
        <div>
          <h2 ref={chatTitleRef} id="chat-title" tabIndex={-1}>
            {t("chat.title")}
          </h2>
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
      {session.error ? (
        <div className="chat-request-error" role="alert">
          <strong>
            {session.error.status === 402
              ? t("chat.quotaTitle")
              : t("chat.error")}
          </strong>
          <p>
            {session.error.status === 402
              ? t("chat.quotaDescription")
              : t(session.error.messageKey)}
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
              onFork={(message, opener) => {
                forkOpenerRef.current = opener;
                session.setForkMessage(message);
              }}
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
            value={session.content}
            rows={3}
            maxLength={8000}
            placeholder={t("chat.placeholder")}
            disabled={session.pending || loading}
            onChange={(event) => session.setContent(event.target.value)}
            onKeyDown={onComposerKeyDown}
          />
        </label>
        <Button
          type="submit"
          pending={session.pending}
          disabled={loading || !session.content.trim()}
          icon={<Send size={16} aria-hidden />}
        >
          {session.pending ? t("chat.sending") : t("chat.send")}
        </Button>
      </form>
      <ModeDialog
        open={session.forkMessage !== null}
        title={t("fork.title")}
        description={t("fork.description")}
        pending={session.forkPending}
        pendingLabel={t("fork.pending")}
        returnFocusRef={forkOpenerRef}
        fallbackFocusRef={chatTitleRef}
        onChoose={(mode) => void session.createFork(mode)}
        onClose={() => session.setForkMessage(null)}
      />
    </section>
  );
}
