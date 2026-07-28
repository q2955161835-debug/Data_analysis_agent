"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { ErrorState } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type {
  Conversation,
  ConversationMode,
  Message,
  Project,
  UsageSummary,
  UserAccount,
} from "@/lib/contracts";

import { WorkspaceLayout } from "./workspace-layout";

type WorkspaceData = {
  user: UserAccount;
  usage: UsageSummary;
  project: Project;
  conversations: Conversation[];
};

export function ProjectWorkspace({ projectId }: { projectId: number }) {
  const { t } = useI18n();
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [modeOpen, setModeOpen] = useState(false);
  const [createPending, setCreatePending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let current = true;
    setLoadError(null);
    Promise.all([
      api<UserAccount>("/me"),
      api<UsageSummary>("/me/usage"),
      api<Project>(`/projects/${projectId}`),
      api<Conversation[]>(`/projects/${projectId}/conversations`),
    ])
      .then(([user, usage, project, conversations]) => {
        if (!current) return;
        setData({ user, usage, project, conversations });
        setSelectedId((selected) => selected ?? conversations[0]?.id ?? null);
      })
      .catch((error) => {
        if (!current) return;
        setLoadError(
          error instanceof ApiError
            ? error.messageKey
            : "errors.generic.request",
        );
      });
    return () => {
      current = false;
    };
  }, [projectId, reload]);

  useEffect(() => {
    if (selectedId === null) {
      setMessages([]);
      return;
    }
    let current = true;
    setMessages([]);
    setMessagesLoading(true);
    setMessageError(null);
    api<Message[]>(`/conversations/${selectedId}/messages`)
      .then((loaded) => {
        if (current) setMessages(loaded);
      })
      .catch((error) => {
        if (!current) return;
        setMessageError(
          error instanceof ApiError
            ? error.messageKey
            : "errors.generic.request",
        );
      })
      .finally(() => {
        if (current) setMessagesLoading(false);
      });
    return () => {
      current = false;
    };
  }, [selectedId]);

  const selectedConversation = useMemo(
    () =>
      data?.conversations.find((item) => item.id === selectedId) ?? null,
    [data?.conversations, selectedId],
  );

  const replaceConversation = useCallback((conversation: Conversation) => {
    setData((current) =>
      current
        ? {
            ...current,
            conversations: current.conversations.map((item) =>
              item.id === conversation.id ? conversation : item,
            ),
          }
        : current,
    );
  }, []);

  function selectConversation(id: number) {
    setSelectedId(id);
  }

  function acceptConversation(conversation: Conversation) {
    setData((current) =>
      current
        ? {
            ...current,
            conversations: current.conversations.some(
              (item) => item.id === conversation.id,
            )
              ? current.conversations
              : [...current.conversations, conversation],
          }
        : current,
    );
    setSelectedId(conversation.id);
  }

  async function createConversation(mode: ConversationMode) {
    setCreatePending(true);
    setActionError(null);
    try {
      const conversation = await api<Conversation>(
        `/projects/${projectId}/conversations`,
        {
          method: "POST",
          body: JSON.stringify({ mode }),
        },
      );
      setModeOpen(false);
      acceptConversation(conversation);
    } catch (error) {
      setActionError(
        error instanceof ApiError
          ? error.messageKey
          : "errors.generic.request",
      );
    } finally {
      setCreatePending(false);
    }
  }

  if (loadError) {
    return (
      <main className="portal-state">
        <ErrorState
          title={t("workspace.loadError")}
          description={t(loadError)}
          actionLabel={t("common.retry")}
          onRetry={() => {
            setData(null);
            setReload((value) => value + 1);
          }}
        />
      </main>
    );
  }
  if (!data) {
    return (
      <main className="portal-state">
        <p role="status">{t("workspace.loading")}</p>
      </main>
    );
  }

  return (
    <WorkspaceLayout
      data={data}
      selectedId={selectedId}
      selectedConversation={selectedConversation}
      messages={messages}
      messagesLoading={messagesLoading}
      messageError={messageError}
      actionError={actionError}
      modeOpen={modeOpen}
      createPending={createPending}
      onSelect={selectConversation}
      onMessagesChange={setMessages}
      onConversationChange={replaceConversation}
      onFork={acceptConversation}
      onOpenMode={() => setModeOpen(true)}
      onCloseMode={() => setModeOpen(false)}
      onCreate={(mode) => void createConversation(mode)}
    />
  );
}
