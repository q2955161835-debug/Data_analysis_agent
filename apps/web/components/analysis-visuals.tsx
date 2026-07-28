"use client";

import * as echarts from "echarts";
import { useEffect, useRef } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { useTheme } from "@/components/providers/theme-provider";
import type { SurveySummary } from "@/lib/contracts";
import { chartThemeColors } from "@/lib/theme-tokens";
import {
  AnalysisChartDetails,
  type AnalysisChartKind,
} from "./analysis-chart-details";
import {
  analysisChartData,
  type AnalysisChartData,
} from "./analysis-chart-data";

type ChartDefinition = {
  key: AnalysisChartKind;
  titleKey: string;
  option: echarts.EChartsOption | null;
};

function chartDefinitions(data: AnalysisChartData): ChartDefinition[] {
  return [
    {
      key: "alpha",
      titleKey: "analysis.alpha",
      option:
        data.alpha === null
          ? null
          : {
              series: [
                {
                  type: "gauge",
                  min: 0,
                  max: 1,
                  detail: { formatter: "{value}" },
                  data: [{ value: data.alpha }],
                },
              ],
            },
    },
    {
      key: "relations",
      titleKey: "analysis.relations",
      option: data.correlations.length
        ? {
            tooltip: {},
            series: [
              {
                type: "graph",
                layout: "circular",
                data: data.variables.map((name) => ({ name })),
                links: data.correlations.map((row) => ({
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
      option: data.correlations.length
        ? {
            tooltip: {},
            xAxis: { type: "category", data: data.variables },
            yAxis: { type: "category", data: data.variables },
            visualMap: { min: -1, max: 1, calculable: true, orient: "horizontal" },
            series: [
              {
                type: "heatmap",
                data: data.correlations.flatMap((row) => {
                  const x = data.variables.indexOf(row.x);
                  const y = data.variables.indexOf(row.y);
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
      option: data.coefficients.length
        ? {
            tooltip: {},
            xAxis: { type: "value" },
            yAxis: {
              type: "category",
              data: data.coefficients.map((row) => row.name),
            },
            series: [
              {
                type: "bar",
                data: data.coefficients.map((row) => row.coef),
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
    const colors = chartThemeColors(theme);
    const chart = echarts.init(host.current);
    chart.setOption({
      backgroundColor: "transparent",
      color: [colors.accent],
      textStyle: { color: colors.text },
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
  const data = analysisChartData(summary);
  return (
    <section className="analysis-visuals" aria-labelledby="analysis-visuals-title">
      <h3 id="analysis-visuals-title">{t("analysis.visuals")}</h3>
      <div className="analysis-chart-grid">
        {chartDefinitions(data).map((chart) => (
          <article
            key={chart.key}
            className="analysis-chart"
            data-testid={chart.option ? "chart-real" : "chart-empty"}
            data-chart-state={chart.option ? "real" : "empty"}
          >
            <h4>{t(chart.titleKey)}</h4>
            {chart.option ? (
              <>
                <RealChart label={t(chart.titleKey)} option={chart.option} />
                <AnalysisChartDetails data={data} kind={chart.key} />
              </>
            ) : (
              <p>{t("analysis.chartEmpty")}</p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
