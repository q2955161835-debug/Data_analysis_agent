"use client";

import { X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import { IconButton } from "./icon-button";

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

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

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
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const returnTarget =
      returnFocusRef?.current ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    const focusable = () =>
      dialog
        ? Array.from(
            dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
          )
        : [];

    (initialFocusRef?.current ?? focusable()[0] ?? dialog)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusable();
      if (!elements.length) {
        event.preventDefault();
        dialog?.focus();
        return;
      }
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!dialog?.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      returnTarget?.focus();
    };
  }, [initialFocusRef, open, returnFocusRef]);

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
