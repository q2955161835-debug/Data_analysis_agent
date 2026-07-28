"use client";

import {
  BarChart3,
  FileBox,
  FileOutput,
  MessageSquareText,
  Play,
} from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";

export type WorkspaceTab =
  | "conversation"
  | "executions"
  | "files"
  | "analysis"
  | "deliverables";

const tabs = [
  ["conversation", "workspace.conversation", MessageSquareText],
  ["executions", "workspace.executions", Play],
  ["files", "workspace.files", FileBox],
  ["analysis", "workspace.analysis", BarChart3],
  ["deliverables", "workspace.deliverables", FileOutput],
] as const;

export function WorkspaceTabs({
  active,
  onChange,
}: {
  active: WorkspaceTab;
  onChange: (tab: WorkspaceTab) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="workspace-tabs" role="tablist" aria-label={t("workspace.tabs")}>
      {tabs.map(([id, labelKey, Icon]) => (
        <button
          key={id}
          id={`workspace-tab-${id}`}
          type="button"
          role="tab"
          aria-selected={active === id}
          aria-controls={`workspace-panel-${id}`}
          onClick={() => onChange(id)}
        >
          <Icon size={16} aria-hidden />
          {t(labelKey)}
        </button>
      ))}
    </div>
  );
}
