"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ApiError, api } from "@/lib/api";
import type { Conversation, Project, UsageSummary, UserAccount } from "@/lib/contracts";

import { useConversationMessages } from "./use-conversation-messages";
import { useWorkspaceActions } from "./use-workspace-actions";

type WorkspaceData = {
  user: UserAccount;
  usage: UsageSummary;
  project: Project;
  conversations: Conversation[];
};

const errorKey = (error: unknown): string =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

export function useWorkspaceController(projectId: number) {
  const [loaded, setLoaded] = useState<{
    projectId: number;
    data: WorkspaceData;
  } | null>(null);
  const [selected, setSelected] = useState<{
    projectId: number;
    id: number | null;
  }>({ projectId, id: null });
  const [loadError, setLoadError] = useState<{
    projectId: number;
    key: string;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const activeProjectId = useRef(projectId);
  const selectedIdRef = useRef<number | null>(null);
  const loadVersion = useRef(0);

  const data = loaded?.projectId === projectId ? loaded.data : null;
  const dataReady = data?.project.id === projectId;
  const selectedId = selected.projectId === projectId ? selected.id : null;
  activeProjectId.current = projectId;
  selectedIdRef.current = selectedId;

  useEffect(() => {
    const version = ++loadVersion.current;
    setLoadError(null);
    Promise.all([
      api<UserAccount>("/me"),
      api<UsageSummary>("/me/usage"),
      api<Project>(`/projects/${projectId}`),
      api<Conversation[]>(`/projects/${projectId}/conversations`),
    ])
      .then(([user, usage, project, conversations]) => {
        if (
          activeProjectId.current !== projectId ||
          loadVersion.current !== version
        ) {
          return;
        }
        const priorId = selectedIdRef.current;
        const nextId = conversations.some(
          (item) => item.id === priorId && item.project_id === projectId,
        )
          ? priorId
          : (conversations[0]?.id ?? null);
        selectedIdRef.current = nextId;
        setLoaded({
          projectId,
          data: { user, usage, project, conversations },
        });
        setSelected({ projectId, id: nextId });
      })
      .catch((error: unknown) => {
        if (
          activeProjectId.current === projectId &&
          loadVersion.current === version
        ) {
          setLoadError({ projectId, key: errorKey(error) });
        }
      });
  }, [projectId, reload]);

  const selectedConversation = useMemo(
    () =>
      data?.conversations.find(
        (item) => item.id === selectedId && item.project_id === projectId,
      ) ?? null,
    [data?.conversations, projectId, selectedId],
  );

  function selectConversation(id: number) {
    if (
      !data?.conversations.some(
        (item) => item.id === id && item.project_id === projectId,
      )
    ) {
      return;
    }
    selectedIdRef.current = id;
    setSelected({ projectId, id });
    conversationMessages.reset(id);
    workspaceActions.invalidate();
  }

  function acceptConversation(
    sourceConversationId: number | null,
    conversation: Conversation,
  ) {
    if (
      activeProjectId.current !== projectId ||
      selectedIdRef.current !== sourceConversationId ||
      conversation.project_id !== projectId
    ) {
      return;
    }
    selectedIdRef.current = conversation.id;
    setLoaded((current) =>
      current?.projectId === projectId
        ? {
            ...current,
            data: {
              ...current.data,
              conversations: current.data.conversations.some(
                (item) => item.id === conversation.id,
              )
                ? current.data.conversations
                : [...current.data.conversations, conversation],
            },
          }
        : current,
    );
    setSelected({ projectId, id: conversation.id });
    conversationMessages.reset(conversation.id);
  }

  function replaceConversation(
    sourceConversationId: number,
    conversation: Conversation,
  ) {
    if (
      selectedIdRef.current !== sourceConversationId ||
      conversation.id !== sourceConversationId ||
      conversation.project_id !== projectId
    ) {
      return;
    }
    setLoaded((current) =>
      current?.projectId === projectId
        ? {
            ...current,
            data: {
              ...current.data,
              conversations: current.data.conversations.map((item) =>
                item.id === conversation.id ? conversation : item,
              ),
            },
          }
        : current,
    );
  }

  const conversationMessages = useConversationMessages({
    projectId,
    dataReady,
    selectedId,
    activeProjectId,
    selectedIdRef,
  });
  const workspaceActions = useWorkspaceActions({
    projectId,
    activeProjectId,
    selectedId: selectedIdRef,
    onCreated: acceptConversation,
  });

  function retry() {
    loadVersion.current += 1;
    setLoaded(null);
    setLoadError(null);
    setReload((value) => value + 1);
  }

  return {
    data,
    selectedId,
    selectedConversation,
    messages: conversationMessages.current,
    loadError:
      loadError?.projectId === projectId ? loadError.key : null,
    actions: workspaceActions.current,
    selectConversation,
    replaceMessages: conversationMessages.replace,
    replaceConversation,
    acceptConversation,
    openMode: workspaceActions.open,
    closeMode: workspaceActions.close,
    createConversation: workspaceActions.createConversation,
    retry,
  };
}
