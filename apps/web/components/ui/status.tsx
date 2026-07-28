import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock3,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";

type StatusTone = "neutral" | "success" | "warning" | "danger" | "running";

const ICONS = {
  neutral: Circle,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
  running: Clock3,
};

export function Status({
  tone = "neutral",
  children,
}: {
  tone?: StatusTone;
  children: ReactNode;
}) {
  const Icon = ICONS[tone];
  return (
    <span className={`ui-status ui-status--${tone}`} role="status">
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      <span>{children}</span>
    </span>
  );
}
