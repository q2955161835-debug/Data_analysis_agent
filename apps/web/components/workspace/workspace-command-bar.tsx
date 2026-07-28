import { ArrowLeft } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Status } from "@/components/ui";
import type { Conversation, Project } from "@/lib/contracts";

import { ModeBadge } from "./mode-badge";
import { WorkspaceTabs, type WorkspaceTab } from "./workspace-tabs";

export function WorkspaceCommandBar({
  project,
  conversation,
  activeTab,
  onTabChange,
}: {
  project: Project;
  conversation: Conversation | null;
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="workspace-command">
      <div className="workspace-command__project">
        <a href="/portal">
          <ArrowLeft size={16} aria-hidden />
          {t("workspace.back")}
        </a>
        <div>
          <h1>{project.name}</h1>
          <Status tone={project.status === "active" ? "success" : "neutral"}>
            {project.status === "active"
              ? t("status.active")
              : project.status}
          </Status>
          {conversation ? <ModeBadge mode={conversation.mode} /> : null}
        </div>
      </div>
      <WorkspaceTabs active={activeTab} onChange={onTabChange} />
    </div>
  );
}
