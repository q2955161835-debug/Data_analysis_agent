import { ArrowRight } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { DataTable, EmptyState, Status } from "@/components/ui";
import type { BusinessLine, Project } from "@/lib/contracts";

const BUSINESS_KEYS: Record<BusinessLine, string> = {
  survey: "business.survey",
  econometrics: "business.econometrics",
  scraping: "business.scraping",
  enterprise: "business.enterprise",
};

export function ProjectTable({
  projects,
  onCreate,
}: {
  projects: Project[];
  onCreate: (opener: HTMLButtonElement) => void;
}) {
  const { t } = useI18n();
  if (!projects.length) {
    return (
      <EmptyState
        title={t("portal.empty.title")}
        description={t("portal.empty.description")}
        action={
          <button
            className="project-empty-action"
            type="button"
            onClick={(event) => onCreate(event.currentTarget)}
          >
            {t("portal.newProject")}
          </button>
        }
      />
    );
  }

  return (
    <DataTable
      caption={t("portal.projects")}
      rows={projects}
      rowKey={(project) => project.id}
      emptyMessage={t("portal.empty.title")}
      columns={[
        {
          key: "name",
          header: t("common.name"),
          render: (project) => <strong>{project.name}</strong>,
        },
        {
          key: "business",
          header: t("portal.businessLine"),
          render: (project) => t(BUSINESS_KEYS[project.business_line]),
        },
        {
          key: "status",
          header: t("common.status"),
          render: (project) => (
            <Status tone={project.status === "active" ? "success" : "neutral"}>
              {project.status === "active"
                ? t("status.active")
                : project.status}
            </Status>
          ),
        },
        {
          key: "action",
          header: t("common.action"),
          align: "end",
          render: (project) => (
            <a
              className="project-enter"
              href={`/portal/projects/${project.id}`}
            >
              {t("portal.enterProject")}
              <ArrowRight size={15} aria-hidden />
            </a>
          ),
        },
      ]}
    />
  );
}
