"use client";

import { X } from "lucide-react";
import {
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import { IconButton } from "./icon-button";
import { useDialogFocus } from "./use-dialog-focus";

type DrawerProps = {
  open: boolean;
  title: string;
  closeLabel: string;
  backdropCloseLabel: string;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
};

export function Drawer({
  open,
  title,
  closeLabel,
  backdropCloseLabel,
  onClose,
  initialFocusRef,
  returnFocusRef,
  children,
}: DrawerProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  useDialogFocus({
    open,
    dialogRef,
    initialFocusRef,
    returnFocusRef,
    onClose,
  });

  if (!open) return null;

  return (
    <div className="ui-drawer-layer">
      <button
        type="button"
        className="ui-drawer-backdrop"
        aria-label={backdropCloseLabel}
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className="ui-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="ui-drawer__header">
          <h2 id={titleId}>{title}</h2>
          <IconButton
            label={closeLabel}
            icon={<X size={18} strokeWidth={1.75} aria-hidden />}
            onClick={onClose}
          />
        </header>
        <div className="ui-drawer__content">{children}</div>
      </section>
    </div>
  );
}
