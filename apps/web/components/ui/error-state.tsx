import { AlertCircle } from "lucide-react";

import { Button } from "./button";

export function ErrorState({
  title,
  description,
  actionLabel,
  onRetry,
}: {
  title: string;
  description?: string;
  actionLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <section className="ui-state ui-state--error" role="alert">
      <AlertCircle size={28} strokeWidth={1.75} aria-hidden />
      <h2>{title}</h2>
      {description ? <p>{description}</p> : null}
      {actionLabel && onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          {actionLabel}
        </Button>
      ) : null}
    </section>
  );
}
