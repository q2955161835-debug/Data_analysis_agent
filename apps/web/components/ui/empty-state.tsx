import { Inbox } from "lucide-react";
import { useId, type ReactNode } from "react";

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="ui-state" aria-labelledby={titleId}>
      <Inbox size={28} strokeWidth={1.75} aria-hidden />
      <h2 id={titleId}>{title}</h2>
      {description ? <p>{description}</p> : null}
      {action}
    </section>
  );
}
