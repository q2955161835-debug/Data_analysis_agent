"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";

import { ApiError, api } from "@/lib/api";
import type { Message } from "@/lib/contracts";

type MessagesState = {
  projectId: number;
  conversationId: number | null;
  items: Message[];
  loading: boolean;
  error: string | null;
};

const emptyMessages = (
  projectId: number,
  conversationId: number | null,
): MessagesState => ({
  projectId,
  conversationId,
  items: [],
  loading: conversationId !== null,
  error: null,
});

const errorKey = (error: unknown): string =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

export function useConversationMessages({
  projectId,
  dataReady,
  selectedId,
  activeProjectId,
  selectedIdRef,
}: {
  projectId: number;
  dataReady: boolean;
  selectedId: number | null;
  activeProjectId: MutableRefObject<number>;
  selectedIdRef: MutableRefObject<number | null>;
}) {
  const [state, setState] = useState<MessagesState>(
    emptyMessages(projectId, null),
  );
  const requestVersion = useRef(0);
  const current =
    state.projectId === projectId && state.conversationId === selectedId
      ? state
      : emptyMessages(projectId, selectedId);

  useEffect(() => {
    if (!dataReady || selectedId === null) {
      setState(emptyMessages(projectId, null));
      return;
    }
    const controller = new AbortController();
    const version = ++requestVersion.current;
    setState(emptyMessages(projectId, selectedId));
    api<Message[]>(`/conversations/${selectedId}/messages`, {
      signal: controller.signal,
    })
      .then((items) => {
        if (
          activeProjectId.current === projectId &&
          selectedIdRef.current === selectedId &&
          requestVersion.current === version
        ) {
          setState({
            projectId,
            conversationId: selectedId,
            items,
            loading: false,
            error: null,
          });
        }
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          activeProjectId.current !== projectId ||
          selectedIdRef.current !== selectedId ||
          requestVersion.current !== version
        ) {
          return;
        }
        setState({
          projectId,
          conversationId: selectedId,
          items: [],
          loading: false,
          error: errorKey(error),
        });
      });
    return () => {
      controller.abort();
    };
  }, [
    activeProjectId,
    dataReady,
    projectId,
    selectedId,
    selectedIdRef,
  ]);

  function reset(conversationId: number | null) {
    requestVersion.current += 1;
    setState(emptyMessages(projectId, conversationId));
  }

  function replace(sourceConversationId: number, items: Message[]) {
    if (selectedIdRef.current !== sourceConversationId) return;
    setState((existing) =>
      existing.projectId === projectId &&
        existing.conversationId === sourceConversationId
        ? {
            projectId,
            conversationId: sourceConversationId,
            items,
            loading: false,
            error: null,
          }
        : existing,
    );
  }

  return { current, reset, replace };
}
