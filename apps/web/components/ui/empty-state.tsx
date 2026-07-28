import { Inbox } from "lucide-react";
import type { ReactNode } from "react";

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <section className="ui-state" aria-labelledby="empty-state-title">
      <Inbox size={28} strokeWidth={1.75} aria-hidden />
      <h2 id="empty-state-title">{title}</h2>
      {description ? <p>{description}</p> : null}
      {action}
    </section>
  );
}
