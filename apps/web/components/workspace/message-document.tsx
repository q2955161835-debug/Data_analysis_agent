import { GitFork } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button } from "@/components/ui";
import type { Message } from "@/lib/contracts";

const ROLE_KEYS: Record<string, string> = {
  user: "chat.user",
  assistant: "chat.assistant",
  system: "chat.system",
};

export function MessageDocument({
  message,
  onFork,
  }: {
  message: Message;
  onFork: (message: Message, opener: HTMLButtonElement) => void;
}) {
  const { formatDate, t } = useI18n();
  return (
    <article className="message-document" tabIndex={0}>
      <aside className="message-document__meta">
        <strong>{t(ROLE_KEYS[message.role] ?? "chat.system")}</strong>
        <time dateTime={message.created_at}>
          {formatDate(message.created_at)}
        </time>
      </aside>
      <div className="message-document__body">
        <p>{message.content}</p>
        <Button
          type="button"
          variant="ghost"
          className="message-document__fork"
          icon={<GitFork size={15} aria-hidden />}
          onClick={(event) => onFork(message, event.currentTarget)}
        >
          {t("fork.action")}
        </Button>
      </div>
    </article>
  );
}
