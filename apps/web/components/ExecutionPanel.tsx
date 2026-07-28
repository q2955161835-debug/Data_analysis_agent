"use client";

import { Play } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, EmptyState, ErrorState, Status } from "@/components/ui";
import { ApiError, api, apiBlob, encodePathSegment } from "@/lib/api";
import type { Execution } from "@/lib/contracts";

const errorKey = (error: unknown) =>
  error instanceof ApiError ? error.messageKey : "errors.generic.request";

export function ExecutionImages({
  projectId,
  images,
}: {
  projectId: number;
  images: string[];
}) {
  const [sources, setSources] = useState<Array<{ name: string; url: string }>>([]);

  useEffect(() => {
    let current = true;
    const urls = new Set<string>();
    const revoke = (url: string) => {
      URL.revokeObjectURL(url);
      urls.delete(url);
    };
    const revokeAll = () => {
      [...urls].forEach(revoke);
    };
    setSources([]);
    Promise.all(
      images.map(async (name) => {
        const blob = await apiBlob(
          `/projects/${projectId}/outputs/${encodePathSegment(name)}`,
        );
        const url = URL.createObjectURL(blob);
        urls.add(url);
        if (!current) {
          revoke(url);
          return null;
        }
        return { name, url };
      }),
    )
      .then((next) => {
        if (current) {
          setSources(
            next.filter(
              (item): item is { name: string; url: string } => item !== null,
            ),
          );
        }
      })
      .catch(() => {
        revokeAll();
        if (current) setSources([]);
      });
    return () => {
      current = false;
      revokeAll();
    };
  }, [images, projectId]);

  if (!sources.length) return null;
  return (
    <div className="execution-images">
      {sources.map(({ name, url }) => (
        // The blob URL is created from an authenticated backend response.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={name} src={url} alt={name} />
      ))}
    </div>
  );
}

export function ExecutionPanel({ projectId }: { projectId: number }) {
  const { formatDate, formatNumber, t } = useI18n();
  const [rows, setRows] = useState<Execution[] | null>(null);
  const [code, setCode] = useState("print('hello')");
  const [timeout, setTimeoutValue] = useState(30);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setRows(null);
    setError(null);
    api<Execution[]>(`/projects/${projectId}/executions`)
      .then((next) => {
        if (current) setRows(next);
      })
      .catch((reason) => {
        if (current) setError(errorKey(reason));
      });
    return () => {
      current = false;
    };
  }, [projectId]);

  async function run() {
    if (!code.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      const created = await api<Execution>(
        `/projects/${projectId}/executions`,
        {
          method: "POST",
          body: JSON.stringify({ code, timeout }),
        },
      );
      setRows((current) => [created, ...(current ?? [])]);
    } catch (reason) {
      setError(errorKey(reason));
    } finally {
      setPending(false);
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
