"use client";

import {
  Activity,
  FileOutput,
  MessageSquareText,
  Play,
} from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { EmptyState } from "@/components/ui";
import type { Deliverable, Execution, Message } from "@/lib/contracts";

type PulseEvent = {
  key: string;
  createdAt: string;
  kind: "message" | "execution" | "deliverable";
  source: string;
  text: string;
};

const hasRealTimestamp = (value: string | null | undefined): value is string =>
  value !== null &&
  value !== undefined &&
  value !== "" &&
  !Number.isNaN(new Date(value).getTime());

export function DataPulse({
  messages,
  executions = [],
  deliverables = [],
}: {
  messages: Message[];
  executions?: Execution[];
  deliverables?: Deliverable[];
}) {
  const { formatDate, formatNumber, t } = useI18n();
  const events: PulseEvent[] = [
    ...messages
      .filter((message) => hasRealTimestamp(message.created_at))
      .map((message) => ({
        key: `message-${message.id}`,
        createdAt: message.created_at,
        kind: "message" as const,
        source: t("pulse.messageSource"),
        text: message.content,
      })),
    ...executions
      .filter((execution) => hasRealTimestamp(execution.created_at))
      .map((execution) => ({
        key: `execution-${execution.id}`,
        createdAt: execution.created_at,
        kind: "execution" as const,
        source: t("pulse.executionSource"),
        text: `${execution.status} · ${formatNumber(execution.duration_ms)} ms`,
      })),
    ...deliverables
      .filter((deliverable) => hasRealTimestamp(deliverable.created_at))
      .map((deliverable) => ({
        key: `deliverable-${deliverable.id}`,
        createdAt: deliverable.created_at,
        kind: "deliverable" as const,
        source: t("pulse.deliverableSource"),
        text: deliverable.filename,
      })),
  ].sort(
    (left, right) =>
      new Date(right.createdAt).getTime() -
      new Date(left.createdAt).getTime(),
  );

  return (
    <section
      className="data-pulse"
      role="region"
      aria-labelledby="data-pulse-title"
    >
      <header className="data-pulse__heading">
        <Activity size={18} aria-hidden />
        <div>
          <h2 id="data-pulse-title">{t("pulse.title")}</h2>
          <p>{t("pulse.description")}</p>
        </div>
      </header>
      <p className="data-pulse__scope">{t("pulse.scope")}</p>
      {events.length ? (
        <ol className="pulse-list">
          {events.map((event) => {
            const Icon =
              event.kind === "message"
                ? MessageSquareText
                : event.kind === "execution"
                  ? Play
                  : FileOutput;
            return (
              <li key={event.key}>
                <span className="pulse-list__marker" aria-hidden>
                  <Icon size={14} />
                </span>
                <div>
                  <time dateTime={event.createdAt}>
                    {formatDate(event.createdAt)}
                  </time>
                  <span className="pulse-list__source">{event.source}</span>
                  <p>{event.text}</p>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <EmptyState
          title={t("pulse.emptyTitle")}
          description={t("pulse.emptyDescription")}
        />
      )}
    </section>
  );
}
