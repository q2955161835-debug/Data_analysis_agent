import { useI18n } from "@/components/providers/i18n-provider";
import type { SurveyAnalysisResponse } from "@/lib/contracts";

export type AnalysisInputs = {
  filename: string;
  title: string;
  likert_items: string[];
  ivs: string[];
  dv: string | null;
  group_cols: string[];
};

export function AnalysisEvidence({
  inputs,
  response,
}: {
  inputs: AnalysisInputs;
  response: SurveyAnalysisResponse;
}) {
  const { t } = useI18n();
  return (
    <section className="analysis-evidence" aria-labelledby="analysis-evidence-title">
      <h3 id="analysis-evidence-title">{t("analysis.evidence")}</h3>
      <ol>
        <li>
          <strong>{t("analysis.inputEvidence")}</strong>
          <p>{inputs.filename}</p>
          <pre>{JSON.stringify(inputs, null, 2)}</pre>
        </li>
        <li>
          <strong>{t("analysis.resultEvidence")}</strong>
          <pre>{JSON.stringify(response.summary ?? {}, null, 2)}</pre>
        </li>
        <li>
          <strong>{t("analysis.deliverableEvidence")}</strong>
          <p>{response.deliverable.filename}</p>
          <p>
            {response.deliverable.kind} · v{response.deliverable.version}
          </p>
        </li>
      </ol>
    </section>
  );
}
