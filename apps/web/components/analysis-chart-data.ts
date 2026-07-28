import type { SurveySummary } from "@/lib/contracts";

export type AnalysisCorrelation = {
  x: string;
  y: string;
  r: number;
  p: number | null;
};

export type AnalysisCoefficient = {
  name: string;
  coef: number;
  p: number | null;
};

export type AnalysisChartData = {
  alpha: number | null;
  correlations: AnalysisCorrelation[];
  variables: string[];
  coefficients: AnalysisCoefficient[];
  r2: number | null;
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export function analysisChartData(
  summary: SurveySummary | null,
): AnalysisChartData {
  const correlations = (summary?.correlations ?? []).flatMap((row) =>
    typeof row.x === "string" &&
    typeof row.y === "string" &&
    finite(row.r)
      ? [
          {
            x: row.x,
            y: row.y,
            r: row.r,
            p: finite(row.p) ? row.p : null,
          },
        ]
      : [],
  );
  const coefficients = (summary?.regression?.coefs ?? []).flatMap((row) =>
    typeof row.name === "string" && finite(row.coef)
      ? [
          {
            name: row.name,
            coef: row.coef,
            p: finite(row.p) ? row.p : null,
          },
        ]
      : [],
  );

  return {
    alpha: finite(summary?.alpha) ? summary.alpha : null,
    correlations,
    variables: Array.from(
      new Set(correlations.flatMap((row) => [row.x, row.y])),
    ),
    coefficients,
    r2: finite(summary?.regression?.r2) ? summary.regression.r2 : null,
  };
}
