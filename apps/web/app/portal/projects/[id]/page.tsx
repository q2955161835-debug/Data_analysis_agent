import { notFound } from "next/navigation";

import { ProjectWorkspace } from "@/components/workspace/project-workspace";

export default async function ProjectWorkspacePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const projectId = Number(id);
  if (!Number.isSafeInteger(projectId) || projectId < 1) notFound();
  return <ProjectWorkspace projectId={projectId} />;
}
