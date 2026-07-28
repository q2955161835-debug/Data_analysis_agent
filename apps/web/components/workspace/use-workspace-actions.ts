"use client";

import { useRef, useState, type MutableRefObject } from "react";

import { ApiError, api } from "@/lib/api";
import type { Conversation, ConversationMode } from "@/lib/contracts";

type ActionState = {
  projectId: number;
  modeOpen: boolean;
  createPending: boolean;
  error: string | null;
};

const initialActions = (projectId: number): ActionState => ({
  projectId,
  modeOpen: false,
  createPending: false,
  error: null,
});

const errorKey = (error: unknown): string =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

export function useWorkspaceActions({
  projectId,
  activeProjectId,
  selectedId,
  onCreated,
}: {
  projectId: number;
  activeProjectId: MutableRefObject<number>;
  selectedId: MutableRefObject<number | null>;
  onCreated: (
    sourceConversationId: number | null,
    conversation: Conversation,
  ) => void;
}) {
  const [state, setState] = useState(() => initialActions(projectId));
  const requestVersion = useRef(0);
  const renderedProjectId = useRef(projectId);
  if (renderedProjectId.current !== projectId) {
    renderedProjectId.current = projectId;
    requestVersion.current += 1;
  }
  const current =
    state.projectId === projectId ? state : initialActions(projectId);

  function update(patch: Partial<Omit<ActionState, "projectId">>) {
    setState((existing) => ({
      ...(existing.projectId === projectId
        ? existing
        : initialActions(projectId)),
      ...patch,
    }));
  }

  function invalidate() {
    requestVersion.current += 1;
    update({ modeOpen: false, createPending: false, error: null });
  }

  async function createConversation(mode: ConversationMode) {
    const sourceProjectId = projectId;
    const sourceConversationId = selectedId.current;
    const version = ++requestVersion.current;
    update({ createPending: true, error: null });
    try {
      const conversation = await api<Conversation>(
        `/projects/${sourceProjectId}/conversations`,
        {
          method: "POST",
          body: JSON.stringify({ mode }),
        },
      );
      if (
        activeProjectId.current !== sourceProjectId ||
        selectedId.current !== sourceConversationId ||
        requestVersion.current !== version ||
        conversation.project_id !== sourceProjectId
      ) {
        return;
      }
      onCreated(sourceConversationId, conversation);
      update({ modeOpen: false, createPending: false, error: null });
    } catch (error) {
      if (
        activeProjectId.current === sourceProjectId &&
        selectedId.current === sourceConversationId &&
        requestVersion.current === version
      ) {
        update({ error: errorKey(error) });
      }
    } finally {
      if (
        activeProjectId.current === sourceProjectId &&
        selectedId.current === sourceConversationId &&
        requestVersion.current === version
      ) {
        update({ createPending: false });
      }
    }
  }

  return {
    current,
    invalidate,
    open: () => update({ modeOpen: true, error: null }),
    close: invalidate,
    createConversation,
  };
}
