import { ArrowLeft, MessageSquareText } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Status } from "@/components/ui";
import type { Conversation, Project } from "@/lib/contracts";

import { ModeBadge } from "./mode-badge";

export function WorkspaceCommandBar({
  project,
  conversation,
}: {
  project: Project;
  conversation: Conversation | null;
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
      <nav aria-label={t("workspace.conversation")}>
        <span aria-current="page">
          <MessageSquareText size={16} aria-hidden />
          {t("workspace.conversation")}
        </span>
      </nav>
    </div>
  );
}
