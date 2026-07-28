import { Compass, Wrench } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import type { ConversationMode } from "@/lib/contracts";

export function ModeBadge({ mode }: { mode: ConversationMode }) {
  const { t } = useI18n();
  const Icon = mode === "pro" ? Wrench : Compass;
  return (
    <span className={`mode-badge mode-badge--${mode}`}>
      <Icon size={13} strokeWidth={1.75} aria-hidden />
      <span>{t(mode === "pro" ? "mode.pro" : "mode.service")}</span>
    </span>
  );
}
