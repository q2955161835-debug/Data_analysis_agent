"use client";

import { Compass, Wrench, X } from "lucide-react";
import { useId, useRef, type RefObject } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { IconButton } from "@/components/ui";
import { useDialogFocus } from "@/components/ui/use-dialog-focus";
import type { ConversationMode } from "@/lib/contracts";

export function ModeDialog({
  open,
  title,
  description,
  pending = false,
  pendingLabel,
  returnFocusRef,
  fallbackFocusRef,
  onChoose,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  pending?: boolean;
  pendingLabel?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onChoose: (mode: ConversationMode) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const firstButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  useDialogFocus({
    open,
    dialogRef,
    initialFocusRef: firstButtonRef,
    returnFocusRef,
    fallbackFocusRef,
    onClose,
    closeEnabled: !pending,
  });

  if (!open) return null;
  return (
    <div className="mode-dialog-layer">
      <button
        type="button"
        className="mode-dialog-backdrop"
        aria-label={t("common.close")}
        disabled={pending}
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className="mode-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={pending || undefined}
        tabIndex={-1}
      >
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
            <p>{description}</p>
          </div>
          <IconButton
            label={t("common.close")}
            icon={<X size={18} aria-hidden />}
            disabled={pending}
            onClick={onClose}
          />
        </header>
        <div className="mode-dialog__choices">
          <ModeChoice
            ref={firstButtonRef}
            icon={<Compass size={20} aria-hidden />}
            title={t("mode.service")}
            description={t("mode.serviceDescription")}
            disabled={pending}
            onClick={() => onChoose("service")}
          />
          <ModeChoice
            icon={<Wrench size={20} aria-hidden />}
            title={t("mode.pro")}
            description={t("mode.proDescription")}
            disabled={pending}
            onClick={() => onChoose("pro")}
          />
        </div>
        {pending && pendingLabel ? (
          <p className="mode-dialog__pending" role="status" aria-live="polite">
            {pendingLabel}
          </p>
        ) : null}
      </section>
    </div>
  );
}

function ModeChoice({
  ref,
  icon,
  title,
  description,
  disabled,
  onClick,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  icon: React.ReactNode;
  title: string;
  description: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className="mode-choice"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="mode-choice__icon">{icon}</span>
      <span>
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
    </button>
  );
}
