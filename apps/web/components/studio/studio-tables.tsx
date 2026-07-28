import { useI18n } from "@/components/providers/i18n-provider";
import { DataTable } from "@/components/ui";
import type {
  AdminEscalation,
  AdminUser,
  AuditLog,
} from "@/lib/contracts";

function plainDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  const serialized = JSON.stringify(detail);
  return serialized ?? String(detail);
}

export function StudioTables({
  escalations,
  audit,
  users,
}: {
  escalations: AdminEscalation[];
  audit: AuditLog[];
  users: AdminUser[];
}) {
  const { formatDate, formatNumber, t } = useI18n();
  return (
    <div className="studio-tables">
      <DataTable
        caption={t("studio.escalations")}
        rows={escalations}
        rowKey={(row) => row.id}
        emptyMessage={t("studio.empty")}
        columns={[
          {
            key: "project",
            header: t("studio.project"),
            render: (row) => row.project_name,
          },
          {
            key: "user",
            header: t("studio.userId"),
            render: (row) => formatNumber(row.user_id),
          },
          {
            key: "mode",
            header: t("studio.mode"),
            render: (row) => row.mode,
          },
          {
            key: "state",
            header: t("studio.state"),
            render: (row) => row.state,
          },
          {
            key: "title",
            header: t("studio.subject"),
            render: (row) => row.title,
          },
          {
            key: "created",
            header: t("studio.createdAt"),
            render: (row) => (
              <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
            ),
          },
        ]}
      />
      <DataTable
        caption={t("studio.audit")}
        rows={audit}
        rowKey={(row) => row.id}
        emptyMessage={t("studio.empty")}
        columns={[
          {
            key: "user",
            header: t("studio.userId"),
            render: (row) =>
              row.user_id === null ? "—" : formatNumber(row.user_id),
          },
          {
            key: "action",
            header: t("studio.action"),
            render: (row) => row.action,
          },
          {
            key: "detail",
            header: t("studio.detail"),
            render: (row) => (
              <code className="studio-detail">{plainDetail(row.detail)}</code>
            ),
          },
          {
            key: "created",
            header: t("studio.createdAt"),
            render: (row) => (
              <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
            ),
          },
        ]}
      />
      <DataTable
        caption={t("studio.users")}
        rows={users}
        rowKey={(row) => row.id}
        emptyMessage={t("studio.empty")}
        columns={[
          {
            key: "id",
            header: t("studio.userId"),
            render: (row) => formatNumber(row.id),
          },
          {
            key: "email",
            header: t("studio.email"),
            render: (row) => row.email,
          },
          {
            key: "name",
            header: t("studio.displayName"),
            render: (row) => row.display_name,
          },
          {
            key: "plan",
            header: t("studio.plan"),
            render: (row) => row.plan_code || "—",
          },
          {
            key: "created",
            header: t("studio.createdAt"),
            render: (row) => (
              <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
            ),
          },
        ]}
      />
    </div>
  );
}
