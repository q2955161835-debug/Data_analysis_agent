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
  messages: Message[];
  messagesLoading: boolean;
  messageError: string | null;
  actionError: string | null;
  modeOpen: boolean;
  createPending: boolean;
  onSelect: (id: number) => void;
  onMessagesChange: (messages: Message[]) => void;
  onConversationChange: (conversation: Conversation) => void;
  onFork: (conversation: Conversation) => void;
  onOpenMode: () => void;
  onCloseMode: () => void;
  onCreate: (mode: ConversationMode) => void;
};

export function WorkspaceLayout({
  data,
  selectedId,
  selectedConversation,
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
          {messageError ? (
            <ErrorState
              title={t("workspace.messagesError")}
              description={t(messageError)}
            />
          ) : selectedConversation ? (
            <ChatPanel
              conversation={selectedConversation}
              messages={messages}
              loading={messagesLoading}
              onMessagesChange={onMessagesChange}
              onConversationChange={onConversationChange}
              onFork={onFork}
            />
          ) : (
            <EmptyState
              title={t("workspace.noConversation")}
              description={t("workspace.noConversationDescription")}
            />
          )}
        </div>
        <aside className="workspace-right">
          <DataPulse messages={messages} />
        </aside>
      </main>
      <ModeDialog
        open={modeOpen}
        title={t("conversation.selectMode")}
        description={t("conversation.selectModeDescription")}
        pending={createPending}
        onChoose={onCreate}
        onClose={onCloseMode}
      />
    </div>
  );
}
