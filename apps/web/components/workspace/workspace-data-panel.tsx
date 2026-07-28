import dynamic from "next/dynamic";

import { DeliverablesPanel } from "@/components/DeliverablesPanel";
import { ExecutionPanel } from "@/components/ExecutionPanel";
import { FilesPanel } from "@/components/FilesPanel";
import type { Deliverable, Execution } from "@/lib/contracts";

import type { WorkspaceTab } from "./workspace-tabs";

const AnalysisPanel = dynamic(() =>
  import("@/components/AnalysisPanel").then((module) => module.AnalysisPanel),
);

export function WorkspaceDataPanel({
  active,
  projectId,
  onExecutionsLoaded,
  onDeliverablesLoaded,
}: {
  active: Exclude<WorkspaceTab, "conversation">;
  projectId: number;
  onExecutionsLoaded: (sourceProjectId: number, rows: Execution[]) => void;
  onDeliverablesLoaded: (sourceProjectId: number, rows: Deliverable[]) => void;
}) {
  if (active === "executions") {
    return (
      <ExecutionPanel projectId={projectId} onLoaded={onExecutionsLoaded} />
    );
  }
  if (active === "files") {
    return <FilesPanel projectId={projectId} />;
  }
  if (active === "analysis") {
    return <AnalysisPanel projectId={projectId} />;
  }
  return (
    <DeliverablesPanel projectId={projectId} onLoaded={onDeliverablesLoaded} />
  );
}
