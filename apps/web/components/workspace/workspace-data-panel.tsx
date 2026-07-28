import dynamic from "next/dynamic";

import { DeliverablesPanel } from "@/components/DeliverablesPanel";
import { ExecutionPanel } from "@/components/ExecutionPanel";
import { FilesPanel } from "@/components/FilesPanel";

import type { WorkspaceTab } from "./workspace-tabs";

const AnalysisPanel = dynamic(() =>
  import("@/components/AnalysisPanel").then((module) => module.AnalysisPanel),
);

export function WorkspaceDataPanel({
  active,
  projectId,
}: {
  active: Exclude<WorkspaceTab, "conversation">;
  projectId: number;
}) {
  if (active === "executions") {
    return <ExecutionPanel projectId={projectId} />;
  }
  if (active === "files") {
    return <FilesPanel projectId={projectId} />;
  }
  if (active === "analysis") {
    return <AnalysisPanel projectId={projectId} />;
  }
  return <DeliverablesPanel projectId={projectId} />;
}
