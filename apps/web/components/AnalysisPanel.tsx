"use client";

import { BarChart3 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, ErrorState } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type {
  ProjectFile,
  SurveyAnalysisResponse,
} from "@/lib/contracts";

import {
  AnalysisEvidence,
  type AnalysisInputs,
} from "./analysis-evidence";
import { AnalysisVisuals } from "./analysis-visuals";

const splitValues = (value: string) =>
  value
    .split(/[,，\n]+/u)
    .map((item) => item.trim())
    .filter(Boolean);

type AnalysisFailure = {
  messageKey: string;
  missingColumns: string[];
};

const analysisFailure = (error: unknown): AnalysisFailure =>
  error instanceof ApiError
    ? {
        messageKey: error.messageKey,
        missingColumns: error.details.missingColumns ?? [],
      }
    : { messageKey: "errors.generic.request", missingColumns: [] };

export function AnalysisPanel({ projectId }: { projectId: number }) {
  const { t } = useI18n();
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [filename, setFilename] = useState("");
  const [title, setTitle] = useState(() => t("analysis.defaultTitle"));
  const [likert, setLikert] = useState("");
  const [ivs, setIvs] = useState("");
  const [dv, setDv] = useState("");
  const [groups, setGroups] = useState("");
  const [response, setResponse] = useState<{
    inputs: AnalysisInputs;
    value: SurveyAnalysisResponse;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AnalysisFailure | null>(null);
  const activeProjectId = useRef(projectId);
  const mutationVersion = useRef(0);
  const defaultTitle = useRef(t("analysis.defaultTitle"));
  defaultTitle.current = t("analysis.defaultTitle");

  if (activeProjectId.current !== projectId) {
    activeProjectId.current = projectId;
    mutationVersion.current += 1;
  }

  useLayoutEffect(() => {
    setFiles(null);
    setFilename("");
    setTitle(defaultTitle.current);
    setLikert("");
    setIvs("");
    setDv("");
    setGroups("");
    setResponse(null);
    setPending(false);
    setError(null);
  }, [projectId]);

  const analysisState = pending
    ? "loading"
    : error
      ? "error"
      : response
        ? "real"
        : "empty";

  useEffect(() => {
    let current = true;
    setFiles(null);
    setError(null);
    api<ProjectFile[]>(`/projects/${projectId}/files`)
      .then((rows) => {
        if (!current) return;
        setFiles(rows);
        setFilename((existing) =>
          rows.some((row) => row.filename === existing)
            ? existing
            : (rows[0]?.filename ?? ""),
        );
      })
      .catch((reason) => {
        if (current) setError(analysisFailure(reason));
      });
    return () => {
      current = false;
    };
  }, [projectId]);

  async function submit() {
    if (!filename || pending) return;
    const sourceProjectId = projectId;
    const version = ++mutationVersion.current;
    const isCurrent = () =>
      activeProjectId.current === sourceProjectId &&
      mutationVersion.current === version;
    const inputs: AnalysisInputs = {
      filename,
      title: title.trim() || t("analysis.defaultTitle"),
      likert_items: splitValues(likert),
      ivs: splitValues(ivs),
      dv: dv.trim() || null,
      group_cols: splitValues(groups),
    };
    setPending(true);
    setError(null);
    setResponse(null);
    try {
      const value = await api<SurveyAnalysisResponse>(
        `/projects/${sourceProjectId}/analyses/survey`,
        { method: "POST", body: JSON.stringify(inputs) },
      );
      if (!isCurrent()) return;
      setResponse({ inputs, value });
    } catch (reason) {
      if (!isCurrent()) return;
      setError(analysisFailure(reason));
    } finally {
      if (isCurrent()) setPending(false);
    }
  }

  return (
    <section
      className="data-panel"
      aria-labelledby="analysis-title"
      data-testid="analysis-panel"
      data-analysis-state={analysisState}
    >
      <header className="panel-heading">
        <div>
          <h2 id="analysis-title">{t("analysis.title")}</h2>
          <p>{t("analysis.description")}</p>
        </div>
      </header>
      <div className="analysis-form">
        <label>
          <span>{t("analysis.filename")}</span>
          <select
            value={filename}
            disabled={files === null || files.length === 0}
            onChange={(event) => setFilename(event.target.value)}
          >
            {files?.length ? (
              files.map((file) => (
                <option key={file.filename} value={file.filename}>
                  {file.filename}
                </option>
              ))
            ) : (
              <option value="">{t("analysis.noFiles")}</option>
            )}
          </select>
        </label>
        <label>
          <span>{t("analysis.reportTitle")}</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          <span>{t("analysis.likert")}</span>
          <textarea value={likert} onChange={(event) => setLikert(event.target.value)} />
        </label>
        <label>
          <span>{t("analysis.ivs")}</span>
          <textarea value={ivs} onChange={(event) => setIvs(event.target.value)} />
        </label>
        <label>
          <span>{t("analysis.dv")}</span>
          <input value={dv} onChange={(event) => setDv(event.target.value)} />
        </label>
        <label>
          <span>{t("analysis.groups")}</span>
          <textarea value={groups} onChange={(event) => setGroups(event.target.value)} />
        </label>
        <Button
          type="button"
          disabled={!filename}
          pending={pending}
          icon={<BarChart3 size={16} aria-hidden />}
          onClick={() => void submit()}
        >
          {t("analysis.submit")}
        </Button>
      </div>
      {pending ? <p role="status">{t("analysis.pending")}</p> : null}
      {error ? (
        <ErrorState
          title={t("analysis.error")}
          description={[
            t(error.messageKey),
            error.missingColumns.join(", "),
          ]
            .filter(Boolean)
            .join(" ")}
        />
      ) : null}
      {response ? (
        <>
          <p className="analysis-success" role="status">
            {t("analysis.success")}
          </p>
          {response.value.warnings?.length ? (
            <section className="analysis-warnings">
              <h3>{t("analysis.warnings")}</h3>
              <ul>
                {response.value.warnings.map((warning, index) => (
                  <li key={`${index}-${warning}`}>{warning}</li>
                ))}
              </ul>
            </section>
          ) : null}
          <AnalysisVisuals summary={response.value.summary ?? null} />
          <AnalysisEvidence inputs={response.inputs} response={response.value} />
        </>
      ) : !pending && !error ? (
        <div className="analysis-empty">
          <p>{t("analysis.empty")}</p>
          <AnalysisVisuals summary={null} />
        </div>
      ) : null}
    </section>
  );
}
