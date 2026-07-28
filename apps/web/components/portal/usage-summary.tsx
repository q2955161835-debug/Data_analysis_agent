import { useI18n } from "@/components/providers/i18n-provider";
import type { UsageSummary as Usage } from "@/lib/contracts";

function UsageTrack({
  label,
  used,
  budget,
}: {
  label: string;
  used: number;
  budget: number;
}) {
  const { formatNumber } = useI18n();
  return (
    <div className="usage-track">
      <span>{label}</span>
      <strong>
        {formatNumber(used)} / {formatNumber(budget)}
      </strong>
      <progress
        aria-label={label}
        max={Math.max(1, budget)}
        value={Math.min(used, Math.max(1, budget))}
      />
    </div>
  );
}

export function UsageSummary({ usage }: { usage: Usage }) {
  const { t } = useI18n();
  return (
    <div className="usage-summary">
      <UsageTrack
        label={t("usage.tokens")}
        used={usage.llm_tokens_used}
        budget={usage.llm_tokens_budget}
      />
      <UsageTrack
        label={t("usage.sandbox")}
        used={usage.sandbox_seconds_used}
        budget={usage.sandbox_seconds_budget}
      />
    </div>
  );
}
