"use client";

import { Activity, MessageSquareText } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { EmptyState } from "@/components/ui";
import type { Message } from "@/lib/contracts";

export function DataPulse({ messages }: { messages: Message[] }) {
  const { formatDate, t } = useI18n();
  const events = messages
    .filter((message) => {
      if (!message.created_at) return false;
      return !Number.isNaN(new Date(message.created_at).getTime());
    })
    .sort(
      (left, right) =>
        new Date(right.created_at).getTime() -
        new Date(left.created_at).getTime(),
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
          {events.map((message) => (
            <li key={message.id}>
              <span className="pulse-list__marker" aria-hidden>
                <MessageSquareText size={14} />
              </span>
              <div>
                <time dateTime={message.created_at}>
                  {formatDate(message.created_at)}
                </time>
                <span className="pulse-list__source">
                  {t("pulse.messageSource")}
                </span>
                <p>{message.content}</p>
              </div>
            </li>
          ))}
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
