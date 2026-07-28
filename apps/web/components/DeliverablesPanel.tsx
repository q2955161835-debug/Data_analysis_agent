"use client";

import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, DataTable, ErrorState } from "@/components/ui";
import { ApiError, api, apiBlob } from "@/lib/api";
import type { Deliverable } from "@/lib/contracts";

const errorKey = (error: unknown) =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

type DeliverablesState = {
  projectId: number;
  rows: Deliverable[] | null;
  downloading: number | null;
  error: string | null;
};

const emptyState = (projectId: number): DeliverablesState => ({
  projectId,
  rows: null,
  downloading: null,
  error: null,
});

export function DeliverablesPanel({
  projectId,
  onLoaded,
}: {
  projectId: number;
  onLoaded?: (sourceProjectId: number, rows: Deliverable[]) => void;
}) {
  const { formatDate, formatNumber, t } = useI18n();
  const activeProjectId = useRef(projectId);
  const listVersion = useRef(0);
  const downloadVersion = useRef(0);
  const [state, setState] = useState<DeliverablesState>(() =>
    emptyState(projectId),
  );

  if (activeProjectId.current !== projectId) {
    activeProjectId.current = projectId;
    listVersion.current += 1;
    downloadVersion.current += 1;
  }

  const isVisibleState = state.projectId === projectId;
  const rows = isVisibleState ? state.rows : null;
  const downloading = isVisibleState ? state.downloading : null;
  const error = isVisibleState ? state.error : null;

  useEffect(() => {
    const sourceProjectId = projectId;
    const version = ++listVersion.current;
    let cancelled = false;
    setState(emptyState(sourceProjectId));
    onLoaded?.(projectId, []);
    api<Deliverable[]>(`/projects/${projectId}/deliverables`)
      .then((next) => {
        if (
          cancelled ||
          activeProjectId.current !== sourceProjectId ||
          listVersion.current !== version
        ) {
          return;
        }
        setState((current) =>
          current.projectId === sourceProjectId
            ? { ...current, rows: next, error: null }
            : current,
        );
        onLoaded?.(sourceProjectId, next);
      })
      .catch((reason) => {
        if (
          cancelled ||
          activeProjectId.current !== sourceProjectId ||
          listVersion.current !== version
        ) {
          return;
        }
        setState((current) =>
          current.projectId === sourceProjectId
            ? { ...current, rows: null, error: errorKey(reason) }
            : current,
        );
        onLoaded?.(sourceProjectId, []);
      });
    return () => {
      cancelled = true;
    };
  }, [onLoaded, projectId]);

  async function download(row: Deliverable) {
    const sourceProjectId = projectId;
    if (downloading !== null || state.projectId !== sourceProjectId) return;
    const version = ++downloadVersion.current;
    const isCurrent = () =>
      activeProjectId.current === sourceProjectId &&
      downloadVersion.current === version;
    setState((current) =>
      current.projectId === sourceProjectId
        ? { ...current, downloading: row.id, error: null }
        : current,
    );
    let url: string | null = null;
    try {
      const blob = await apiBlob(
        `/projects/${sourceProjectId}/deliverables/${row.id}/download`,
      );
      if (!isCurrent()) return;
      url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = row.filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    } catch (reason) {
      if (!isCurrent()) return;
      setState((current) =>
        current.projectId === sourceProjectId
          ? { ...current, error: errorKey(reason) }
          : current,
      );
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (isCurrent()) {
        setState((current) =>
          current.projectId === sourceProjectId
            ? { ...current, downloading: null }
            : current,
        );
      }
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
