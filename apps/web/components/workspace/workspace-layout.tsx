import { Plus } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { ProductHeader } from "@/components/portal/product-header";
import { Button, EmptyState, ErrorState } from "@/components/ui";
import type {
  Conversation,
  ConversationMode,
  Deliverable,
  Execution,
  Message,
  Project,
  UsageSummary,
  UserAccount,
} from "@/lib/contracts";

import { ChatPanel } from "./chat-panel";
import { ConversationTree } from "./conversation-tree";
import { DataPulse } from "./data-pulse";
import { ModeDialog } from "./mode-dialog";
import { WorkspaceCommandBar } from "./workspace-command-bar";
import { WorkspaceDataPanel } from "./workspace-data-panel";
import type { WorkspaceTab } from "./workspace-tabs";

type WorkspaceLayoutProps = {
  data: {
    user: UserAccount;
    usage: UsageSummary;
    project: Project;
    conversations: Conversation[];
  };
  selectedId: number | null;
  selectedConversation: Conversation | null;
  messagesConversationId: number | null;
  messages: Message[];
  messagesLoading: boolean;
  messageError: string | null;
  actionError: string | null;
  modeOpen: boolean;
  createPending: boolean;
  onSelect: (id: number) => void;
  onMessagesChange: (sourceConversationId: number, messages: Message[]) => void;
  onConversationChange: (
    sourceConversationId: number,
    conversation: Conversation,
  ) => void;
  onFork: (
    sourceConversationId: number,
    conversation: Conversation,
  ) => void;
  onOpenMode: () => void;
  onCloseMode: () => void;
  onCreate: (mode: ConversationMode) => void;
};

type LoadedDataEvents = {
  projectId: number;
  executions: Execution[];
  deliverables: Deliverable[];
};

export function WorkspaceLayout({
  data,
  selectedId,
  selectedConversation,
  messagesConversationId,
  messages,
  messagesLoading,
  messageError,
  actionError,
  modeOpen,
  createPending,
  onSelect,
  onMessagesChange,
  onConversationChange,
  onFork,
  onOpenMode,
  onCloseMode,
  onCreate,
}: WorkspaceLayoutProps) {
  const { t } = useI18n();
  const newConversationRef = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("conversation");
  const [loadedEvents, setLoadedEvents] = useState<LoadedDataEvents>(() => ({
    projectId: data.project.id,
    executions: [],
    deliverables: [],
  }));
  const activeProjectId = useRef(data.project.id);
  activeProjectId.current = data.project.id;
  const visibleEvents =
    loadedEvents.projectId === data.project.id
      ? loadedEvents
      : {
          projectId: data.project.id,
          executions: [],
          deliverables: [],
        };
  const onExecutionsLoaded = useCallback(
    (sourceProjectId: number, rows: Execution[]) => {
      if (activeProjectId.current !== sourceProjectId) return;
      setLoadedEvents((current) => ({
        projectId: sourceProjectId,
        executions: rows,
        deliverables:
          current.projectId === sourceProjectId ? current.deliverables : [],
      }));
    },
    [],
  );
  const onDeliverablesLoaded = useCallback(
    (sourceProjectId: number, rows: Deliverable[]) => {
      if (activeProjectId.current !== sourceProjectId) return;
      setLoadedEvents((current) => ({
        projectId: sourceProjectId,
        executions:
          current.projectId === sourceProjectId ? current.executions : [],
        deliverables: rows,
      }));
    },
    [],
  );
  const ownsMessages =
    selectedConversation !== null &&
    data.conversations.some(
      (conversation) => conversation.id === selectedConversation.id,
    ) &&
    selectedConversation.id === selectedId &&
    messagesConversationId === selectedId;
  const visibleMessages = ownsMessages ? messages : [];
  const visibleMessagesLoading = ownsMessages ? messagesLoading : false;
  const visibleMessageError = ownsMessages ? messageError : null;
  return (
    <div className="workspace-shell">
      <ProductHeader user={data.user} usage={data.usage} />
      <WorkspaceCommandBar
        project={data.project}
        conversation={selectedConversation}
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />
      {actionError ? (
        <p className="workspace-action-error" role="alert">
          {t(actionError)}
        </p>
      ) : null}
      <main className="workspace-grid">
        <aside className="workspace-left">
          <Button
            ref={newConversationRef}
            type="button"
            className="new-conversation"
            icon={<Plus size={16} aria-hidden />}
            onClick={onOpenMode}
          >
            {t("conversation.new")}
          </Button>
          <ConversationTree
            conversations={data.conversations}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        </aside>
        <div
          id={`workspace-panel-${activeTab}`}
          className="workspace-canvas"
          role="tabpanel"
          aria-labelledby={`workspace-tab-${activeTab}`}
        >
          {activeTab !== "conversation" ? (
            <WorkspaceDataPanel
              active={activeTab}
              projectId={data.project.id}
              onExecutionsLoaded={onExecutionsLoaded}
              onDeliverablesLoaded={onDeliverablesLoaded}
            />
          ) : visibleMessageError ? (
            <ErrorState
              title={t("workspace.messagesError")}
              description={t(visibleMessageError)}
            />
          ) : selectedConversation ? (
            <ChatPanel
              conversation={selectedConversation}
              messages={visibleMessages}
              loading={visibleMessagesLoading}
              onMessagesChange={(nextMessages) =>
                onMessagesChange(selectedConversation.id, nextMessages)
              }
              onConversationChange={(nextConversation) =>
                onConversationChange(
                  selectedConversation.id,
                  nextConversation,
                )
              }
              onFork={(childConversation) =>
                onFork(selectedConversation.id, childConversation)
              }
            />
          ) : (
            <EmptyState
              title={t("workspace.noConversation")}
              description={t("workspace.noConversationDescription")}
            />
          )}
        </div>
        <aside className="workspace-right">
          <DataPulse
            messages={visibleMessages}
            executions={visibleEvents.executions}
            deliverables={visibleEvents.deliverables}
          />
        </aside>
      </main>
      <ModeDialog
        open={modeOpen}
        title={t("conversation.selectMode")}
        description={t("conversation.selectModeDescription")}
        pending={createPending}
        pendingLabel={t("conversation.newPending")}
        returnFocusRef={newConversationRef}
        onChoose={onCreate}
        onClose={onCloseMode}
      />
    </div>
  );
}
