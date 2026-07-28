"use client";

import { useI18n } from "@/components/providers/i18n-provider";
import { ErrorState } from "@/components/ui";

import { useWorkspaceController } from "./use-workspace-controller";
import { WorkspaceLayout } from "./workspace-layout";

export function ProjectWorkspace({ projectId }: { projectId: number }) {
  const { t } = useI18n();
  const controller = useWorkspaceController(projectId);

  if (controller.loadError) {
    return (
      <main className="portal-state">
        <ErrorState
          title={t("workspace.loadError")}
          description={t(controller.loadError)}
          actionLabel={t("common.retry")}
          onRetry={controller.retry}
        />
      </main>
    );
  }
  if (!controller.data) {
    return (
      <main className="portal-state">
        <p role="status">{t("workspace.loading")}</p>
      </main>
    );
  }

  return (
    <WorkspaceLayout
      data={controller.data}
      selectedId={controller.selectedId}
      selectedConversation={controller.selectedConversation}
      messagesConversationId={controller.messages.conversationId}
      messages={controller.messages.items}
      messagesLoading={controller.messages.loading}
      messageError={controller.messages.error}
      actionError={controller.actions.error}
      modeOpen={controller.actions.modeOpen}
      createPending={controller.actions.createPending}
      onSelect={controller.selectConversation}
      onMessagesChange={controller.replaceMessages}
      onConversationChange={controller.replaceConversation}
      onFork={controller.acceptConversation}
      onOpenMode={controller.openMode}
      onCloseMode={controller.closeMode}
      onCreate={(mode) => void controller.createConversation(mode)}
    />
  );
}
