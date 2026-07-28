"use client";

import { Download } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, DataTable, ErrorState } from "@/components/ui";
import { ApiError, api, apiBlob } from "@/lib/api";
import type { Deliverable } from "@/lib/contracts";

const errorKey = (error: unknown) =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

export function DeliverablesPanel({
  projectId,
  onLoaded,
}: {
  projectId: number;
  onLoaded?: (sourceProjectId: number, rows: Deliverable[]) => void;
}) {
  const { formatDate, formatNumber, t } = useI18n();
  const [rows, setRows] = useState<Deliverable[] | null>(null);
  const [downloading, setDownloading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setRows(null);
    setError(null);
    onLoaded?.(projectId, []);
    api<Deliverable[]>(`/projects/${projectId}/deliverables`)
      .then((next) => {
        if (!current) return;
        setRows(next);
        onLoaded?.(projectId, next);
      })
      .catch((reason) => {
        if (!current) return;
        setError(errorKey(reason));
        onLoaded?.(projectId, []);
      });
    return () => {
      current = false;
    };
  }, [onLoaded, projectId]);

  async function download(row: Deliverable) {
    if (downloading !== null) return;
    setDownloading(row.id);
    setError(null);
    let url: string | null = null;
    try {
      const blob = await apiBlob(
        `/projects/${projectId}/deliverables/${row.id}/download`,
      );
      url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = row.filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    } catch (reason) {
      setError(errorKey(reason));
    } finally {
      if (url) URL.revokeObjectURL(url);
      setDownloading(null);
    }
  }

  return (
    <section className="data-panel" aria-labelledby="deliverables-title">
      <header className="panel-heading">
        <div>
          <h2 id="deliverables-title">{t("deliverables.title")}</h2>
          <p>{t("deliverables.description")}</p>
        </div>
      </header>
      {error ? (
        <ErrorState
          title={rows ? t("analysis.error") : t("deliverables.loadError")}
          description={t(error)}
        />
      ) : rows === null ? (
        <p role="status">{t("deliverables.loading")}</p>
      ) : (
        <DataTable
          caption={t("deliverables.catalog")}
          rows={rows}
          rowKey={(row) => row.id}
          emptyMessage={t("deliverables.empty")}
          columns={[
            {
              key: "kind",
              header: t("deliverables.kind"),
              render: (row) => row.kind,
            },
            {
              key: "version",
              header: t("deliverables.version"),
              render: (row) => formatNumber(row.version),
              align: "end",
            },
            {
              key: "filename",
              header: t("deliverables.filename"),
              render: (row) => row.filename,
            },
            {
              key: "note",
              header: t("deliverables.note"),
              render: (row) => row.note || "—",
            },
            {
              key: "created",
              header: t("deliverables.createdAt"),
              render: (row) => (
                <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
              ),
            },
            {
              key: "download",
              header: "",
              render: (row) => (
                <Button
                  type="button"
                  variant="secondary"
                  pending={downloading === row.id}
                  icon={<Download size={15} aria-hidden />}
                  onClick={() => void download(row)}
                >
                  {downloading === row.id
                    ? t("deliverables.downloading")
                    : t("deliverables.download")}
                </Button>
              ),
              align: "end",
            },
          ]}
        />
      )}
    </section>
  );
}
