import { Plus } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { ProductHeader } from "@/components/portal/product-header";
import { Button, EmptyState, ErrorState } from "@/components/ui";
import type {
  Conversation,
  ConversationMode,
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
  const ownsMessages =
    selectedConversation !== null &&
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
      />
      {actionError ? (
        <p className="workspace-action-error" role="alert">
          {t(actionError)}
        </p>
      ) : null}
      <main className="workspace-grid">
        <aside className="workspace-left">
          <Button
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
        <div className="workspace-canvas">
          {visibleMessageError ? (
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
          <DataPulse messages={visibleMessages} />
        </aside>
      </main>
      <ModeDialog
        open={modeOpen}
        title={t("conversation.selectMode")}
        description={t("conversation.selectModeDescription")}
        pending={createPending}
        pendingLabel={t("conversation.newPending")}
        onChoose={onCreate}
        onClose={onCloseMode}
      />
    </div>
  );
}
