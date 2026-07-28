"use client";

import { Play } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, EmptyState, ErrorState, Status } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type { Execution } from "@/lib/contracts";

import { ExecutionImages } from "./execution-images";

export { ExecutionImages } from "./execution-images";

const errorKey = (error: unknown) =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

const mergeExecutions = (current: Execution[], loaded: Execution[]) => {
  const ids = new Set(current.map((row) => row.id));
  return [
    ...current,
    ...loaded.filter((row) => {
      if (ids.has(row.id)) return false;
      ids.add(row.id);
      return true;
    }),
  ];
};

export function ExecutionPanel({
  projectId,
  onLoaded,
}: {
  projectId: number;
  onLoaded?: (sourceProjectId: number, rows: Execution[]) => void;
}) {
  const { formatDate, formatNumber, t } = useI18n();
  const [rows, setRows] = useState<Execution[] | null>(null);
  const [code, setCode] = useState("print('hello')");
  const [timeout, setTimeoutValue] = useState(30);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rowsRef = useRef<Execution[] | null>(null);
  const activeProjectId = useRef(projectId);
  const mutationVersion = useRef(0);
  const listVersion = useRef(0);

  if (activeProjectId.current !== projectId) {
    activeProjectId.current = projectId;
    mutationVersion.current += 1;
    listVersion.current += 1;
  }

  useLayoutEffect(() => {
    rowsRef.current = null;
    setRows(null);
    setCode("print('hello')");
    setTimeoutValue(30);
    setPending(false);
    setError(null);
  }, [projectId]);

  useEffect(() => {
    let current = true;
    const sourceProjectId = projectId;
    const loadVersion = listVersion.current;
    rowsRef.current = null;
    setRows(null);
    setError(null);
    onLoaded?.(projectId, []);
    api<Execution[]>(`/projects/${sourceProjectId}/executions`)
      .then((next) => {
        if (!current || activeProjectId.current !== sourceProjectId) {
          return;
        }
        const merged =
          listVersion.current === loadVersion
            ? next
            : mergeExecutions(rowsRef.current ?? [], next);
        rowsRef.current = merged;
        setRows(merged);
        onLoaded?.(sourceProjectId, merged);
      })
      .catch((reason) => {
        if (
          !current ||
          activeProjectId.current !== sourceProjectId ||
          listVersion.current !== loadVersion
        ) {
          return;
        }
        setError(errorKey(reason));
        onLoaded?.(sourceProjectId, []);
      });
    return () => {
      current = false;
    };
  }, [onLoaded, projectId]);

  async function run() {
    if (!code.trim() || pending) return;
    const sourceProjectId = projectId;
    const version = ++mutationVersion.current;
    const isCurrent = () =>
      activeProjectId.current === sourceProjectId &&
      mutationVersion.current === version;
    setPending(true);
    setError(null);
    try {
      const created = await api<Execution>(
        `/projects/${sourceProjectId}/executions`,
        {
          method: "POST",
          body: JSON.stringify({ code, timeout }),
        },
      );
      if (!isCurrent()) return;
      listVersion.current += 1;
      const nextRows = [created, ...(rowsRef.current ?? [])];
      rowsRef.current = nextRows;
      setRows(nextRows);
      setError(null);
      onLoaded?.(sourceProjectId, nextRows);
    } catch (reason) {
      if (!isCurrent()) return;
      setError(errorKey(reason));
    } finally {
      if (isCurrent()) setPending(false);
    }
  }

  const maxDuration = Math.max(1, ...(rows ?? []).map((row) => row.duration_ms));
  return (
    <section className="data-panel" aria-labelledby="execution-title">
      <header className="panel-heading">
        <div>
          <h2 id="execution-title">{t("execution.title")}</h2>
          <p>{t("execution.description")}</p>
        </div>
      </header>
      <div className="execution-form">
        <label>
          <span>{t("execution.code")}</span>
          <textarea
            rows={7}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <label>
          <span>{t("execution.timeout")}</span>
          <input
            type="number"
            min={0.1}
            max={120}
            step={0.1}
            value={timeout}
            onChange={(event) => setTimeoutValue(Number(event.target.value))}
          />
        </label>
        <Button
          type="button"
          pending={pending}
          icon={<Play size={16} aria-hidden />}
          onClick={() => void run()}
        >
          {pending ? t("execution.running") : t("execution.run")}
        </Button>
      </div>
      {error ? (
        <ErrorState
          title={rows ? t("analysis.error") : t("execution.loadError")}
          description={t(error)}
        />
      ) : rows === null ? (
        <p role="status">{t("execution.loading")}</p>
      ) : rows.length ? (
        <div className="execution-list">
          <h3>{t("execution.history")}</h3>
          {rows.map((row) => (
            <details key={row.id} className="execution-card" open>
              <summary>
                <Status
                  tone={
                    row.status === "ok"
                      ? "success"
                      : row.status === "timeout"
                        ? "warning"
                        : "danger"
                  }
                >
                  {row.status}
                </Status>
                <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
                <span>{formatNumber(row.duration_ms)} ms</span>
              </summary>
              <div
                className="execution-waterfall"
                role="img"
                aria-label={`${t("execution.duration")}: ${row.duration_ms} ms`}
              >
                <span
                  data-status={row.status}
                  style={{ width: `${Math.max(4, (row.duration_ms / maxDuration) * 100)}%` }}
                />
              </div>
              <pre><code>{row.code}</code></pre>
              <h4>{t("execution.stdout")}</h4>
              <pre>{row.stdout || "—"}</pre>
              <h4>{t("execution.stderr")}</h4>
              <pre className="execution-stderr">{row.stderr || "—"}</pre>
              {row.images.length ? (
                <>
                  <h4>{t("execution.images")}</h4>
                  <ExecutionImages projectId={projectId} images={row.images} />
                </>
              ) : null}
            </details>
          ))}
        </div>
      ) : (
        <EmptyState title={t("execution.empty")} />
      )}
    </section>
  );
}
