"use client";

import * as echarts from "echarts";
import { useEffect, useRef } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { useTheme } from "@/components/providers/theme-provider";
import type { SurveySummary } from "@/lib/contracts";

type ChartDefinition = {
  key: string;
  titleKey: string;
  option: echarts.EChartsOption | null;
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function chartDefinitions(summary: SurveySummary | null): ChartDefinition[] {
  const correlations = (summary?.correlations ?? []).filter(
    (
      row,
    ): row is {
      x: string;
      y: string;
      r: number;
      p?: number | null;
    } => typeof row.x === "string" && typeof row.y === "string" && finite(row.r),
  );
  const variables = Array.from(
    new Set(correlations.flatMap((row) => [row.x, row.y])),
  );
  const coefficients = (summary?.regression?.coefs ?? []).filter(
    (
      row,
    ): row is {
      name: string;
      coef: number;
      se?: number | null;
      t?: number | null;
      p?: number | null;
      vif?: number | null;
    } => typeof row.name === "string" && finite(row.coef),
  );
  const alpha =
    summary && finite(summary.alpha) ? (summary.alpha as number) : null;
  return [
    {
      key: "alpha",
      titleKey: "analysis.alpha",
      option:
        alpha === null
          ? null
          : {
              series: [
                {
                  type: "gauge",
                  min: 0,
                  max: 1,
                  detail: { formatter: "{value}" },
                  data: [{ value: alpha }],
                },
              ],
            },
    },
    {
      key: "relations",
      titleKey: "analysis.relations",
      option: correlations.length
        ? {
            tooltip: {},
            series: [
              {
                type: "graph",
                layout: "circular",
                data: variables.map((name) => ({ name })),
                links: correlations.map((row) => ({
                  source: row.x,
                  target: row.y,
                  value: row.r,
                })),
                label: { show: true },
              },
            ],
          }
        : null,
    },
    {
      key: "correlations",
      titleKey: "analysis.correlations",
      option: correlations.length
        ? {
            tooltip: {},
            xAxis: { type: "category", data: variables },
            yAxis: { type: "category", data: variables },
            visualMap: { min: -1, max: 1, calculable: true, orient: "horizontal" },
            series: [
              {
                type: "heatmap",
                data: correlations.flatMap((row) => {
                  const x = variables.indexOf(row.x);
                  const y = variables.indexOf(row.y);
                  return [
                    [x, y, row.r],
                    [y, x, row.r],
                  ];
                }),
              },
            ],
          }
        : null,
    },
    {
      key: "regression",
      titleKey: "analysis.regression",
      option: coefficients.length
        ? {
            tooltip: {},
            xAxis: { type: "value" },
            yAxis: {
              type: "category",
              data: coefficients.map((row) => row.name),
            },
            series: [
              {
                type: "bar",
                data: coefficients.map((row) => row.coef),
              },
            ],
          }
        : null,
    },
  ];
}

function RealChart({
  label,
  option,
}: {
  label: string;
  option: echarts.EChartsOption;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  useEffect(() => {
    if (!host.current) return;
    const styles = getComputedStyle(document.documentElement);
    const textColor =
      styles.getPropertyValue("--text-secondary").trim() ||
      (theme === "dark" ? "#a9bac8" : "#435768");
    const accent =
      styles.getPropertyValue("--accent-cyan").trim() ||
      (theme === "dark" ? "#35d4c8" : "#0c9f98");
    const chart = echarts.init(host.current);
    chart.setOption({
      backgroundColor: "transparent",
      color: [accent],
      textStyle: { color: textColor },
      ...option,
    });
    const resize = () => chart.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      chart.dispose();
    };
  }, [option, theme]);
  return (
    <div
      ref={host}
      className="analysis-chart__host"
      role="img"
      aria-label={label}
    />
  );
}

export function AnalysisVisuals({
  summary,
}: {
  summary: SurveySummary | null;
}) {
  const { t } = useI18n();
  return (
    <section className="analysis-visuals" aria-labelledby="analysis-visuals-title">
      <h3 id="analysis-visuals-title">{t("analysis.visuals")}</h3>
      <div className="analysis-chart-grid">
        {chartDefinitions(summary).map((chart) => (
          <article
            key={chart.key}
            className="analysis-chart"
            data-testid={chart.option ? "chart-real" : "chart-empty"}
            data-chart-state={chart.option ? "real" : "empty"}
          >
            <h4>{t(chart.titleKey)}</h4>
            {chart.option ? (
              <RealChart label={t(chart.titleKey)} option={chart.option} />
            ) : (
              <p>{t("analysis.chartEmpty")}</p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
