"use client";

import { Upload } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, DataTable, ErrorState } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type { ProjectFile } from "@/lib/contracts";

const extensionType = (filename: string) => {
  const extension = filename.split(".").pop()?.toUpperCase();
  return extension && extension !== filename.toUpperCase() ? extension : "—";
};

const errorKey = (error: unknown) =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

export function FilesPanel({ projectId }: { projectId: number }) {
  const { formatFileSize, t } = useI18n();
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [selected, setSelected] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeProjectId = useRef(projectId);
  const mutationVersion = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (activeProjectId.current !== projectId) {
    activeProjectId.current = projectId;
    mutationVersion.current += 1;
  }

  useLayoutEffect(() => {
    setFiles(null);
    setSelected(null);
    setPending(false);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [projectId]);

  useEffect(() => {
    let current = true;
    setFiles(null);
    setError(null);
    api<ProjectFile[]>(`/projects/${projectId}/files`)
      .then((rows) => {
        if (current) setFiles(rows);
      })
      .catch((reason) => {
        if (current) setError(errorKey(reason));
      });
    return () => {
      current = false;
    };
  }, [projectId]);

  async function upload() {
    if (!selected || pending) return;
    const sourceProjectId = projectId;
    const version = ++mutationVersion.current;
    const isCurrent = () =>
      activeProjectId.current === sourceProjectId &&
      mutationVersion.current === version;
    setPending(true);
    setError(null);
    const body = new FormData();
    body.append("file", selected);
    try {
      const created = await api<ProjectFile>(
        `/projects/${sourceProjectId}/files`,
        { method: "POST", body },
      );
      if (!isCurrent()) return;
      setFiles((current) => [
        ...(current ?? []).filter((item) => item.filename !== created.filename),
        created,
      ]);
      setSelected(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (reason) {
      if (!isCurrent()) return;
      setError(errorKey(reason));
    } finally {
      if (isCurrent()) setPending(false);
    }
  }

  return (
    <section className="data-panel" aria-labelledby="files-title">
      <header className="panel-heading">
        <div>
          <h2 id="files-title">{t("files.title")}</h2>
          <p>{t("files.description")}</p>
        </div>
      </header>
      <div className="upload-form">
        <label>
          <span>{t("files.choose")}</span>
          <input
            ref={fileInputRef}
            type="file"
            onChange={(event) => setSelected(event.target.files?.[0] ?? null)}
          />
        </label>
        <Button
          type="button"
          pending={pending}
          disabled={!selected}
          icon={<Upload size={16} aria-hidden />}
          onClick={() => void upload()}
        >
          {pending ? t("files.uploading") : t("files.upload")}
        </Button>
      </div>
      {error ? (
        <ErrorState
          title={files ? t("analysis.error") : t("files.loadError")}
          description={t(error)}
        />
      ) : files === null ? (
        <p role="status">{t("files.loading")}</p>
      ) : (
        <DataTable
          caption={t("files.catalog")}
          rows={files}
          rowKey={(row) => row.filename}
          emptyMessage={t("files.empty")}
          columns={[
            {
              key: "filename",
              header: t("files.filename"),
              render: (row) => row.filename,
            },
            {
              key: "size",
              header: t("files.size"),
              render: (row) => formatFileSize(row.size),
              align: "end",
            },
            {
              key: "type",
              header: t("files.type"),
              render: (row) => extensionType(row.filename),
            },
          ]}
        />
      )}
    </section>
  );
}
