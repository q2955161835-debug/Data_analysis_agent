"use client";

import type { KeyboardEvent } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import type { AnalysisChartData } from "./analysis-chart-data";

export type AnalysisChartKind =
  | "alpha"
  | "relations"
  | "correlations"
  | "regression";

const pValue = (p: number | null, formatNumber: (value: number) => string) =>
  p === null ? "" : ` · p ${formatNumber(p)}`;

function handleDetailsKeyboard(event: KeyboardEvent<HTMLDetailsElement>) {
  const target = event.target as HTMLElement;
  if (
    target.tagName === "SUMMARY" &&
    (event.key === "Enter" || event.key === " ")
  ) {
    event.preventDefault();
    event.currentTarget.open = !event.currentTarget.open;
    return;
  }
  if (event.key !== "Tab" || !event.currentTarget.open) return;

  const summary = event.currentTarget.querySelector("summary");
  const data = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      ".analysis-chart-details__datum",
    ),
  );
  const currentIndex = data.indexOf(target);
  const next = event.shiftKey
    ? currentIndex === 0
      ? summary
      : data[currentIndex - 1]
    : target === summary
      ? data[0]
      : data[currentIndex + 1];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

export function AnalysisChartDetails({
  data,
  kind,
}: {
  data: AnalysisChartData;
  kind: AnalysisChartKind;
}) {
  const { formatNumber, t } = useI18n();
  const alphaValue =
    data.alpha === null
      ? ""
      : `α ${formatNumber(data.alpha)} · ${t("analysis.alphaScale")} 0–1`;

  return (
    <details
      className="analysis-chart-details"
      onKeyDown={handleDetailsKeyboard}
    >
      <summary>{t("analysis.chartDetails")}</summary>
      <p className="analysis-chart-details__legend">
        {t(`analysis.${kind}Legend`)}
      </p>
      {kind === "alpha" && data.alpha !== null ? (
        <p
          className="analysis-chart-details__datum"
          tabIndex={0}
          aria-label={`${t("analysis.alpha")}: ${alphaValue}`}
        >
          {alphaValue}
        </p>
      ) : null}
      {kind === "relations" ? (
        <ul>
          {data.correlations.map((row, index) => {
            const value = `${row.x} → ${row.y} · r ${formatNumber(row.r)}${pValue(row.p, formatNumber)}`;
            return (
              <li
                key={`${row.x}-${row.y}-${index}`}
                className="analysis-chart-details__datum"
                tabIndex={0}
                aria-label={`${t("analysis.relations")}: ${value}`}
              >
                {value}
              </li>
            );
          })}
        </ul>
      ) : null}
      {kind === "correlations" ? (
        <ul>
          {data.correlations.map((row, index) => {
            const value = `${row.x} × ${row.y} · r ${formatNumber(row.r)}${pValue(row.p, formatNumber)}`;
            return (
              <li
                key={`${row.x}-${row.y}-${index}`}
                className="analysis-chart-details__datum"
                tabIndex={0}
                aria-label={`${t("analysis.correlations")}: ${value}`}
              >
                {value}
              </li>
            );
          })}
        </ul>
      ) : null}
      {kind === "regression" ? (
        <>
          {data.r2 !== null ? (
            <p
              className="analysis-chart-details__datum"
              tabIndex={0}
              aria-label={`${t("analysis.regression")}: R² ${formatNumber(data.r2)}`}
            >
              R² {formatNumber(data.r2)}
            </p>
          ) : null}
          <ul>
            {data.coefficients.map((row, index) => {
              const value = `${row.name} · ${t("analysis.coefficient")} ${formatNumber(row.coef)}${pValue(row.p, formatNumber)}`;
              return (
                <li
                  key={`${row.name}-${index}`}
                  className="analysis-chart-details__datum"
                  tabIndex={0}
                  aria-label={`${t("analysis.regression")}: ${value}`}
                >
                  {value}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </details>
  );
}
