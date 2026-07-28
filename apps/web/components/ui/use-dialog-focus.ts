"use client";

import {
  useEffect,
  useRef,
  type RefObject,
} from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function useDialogFocus({
  open,
  dialogRef,
  initialFocusRef,
  returnFocusRef,
  fallbackFocusRef,
  onClose,
  closeEnabled = true,
}: {
  open: boolean;
  dialogRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  closeEnabled?: boolean;
}) {
  const onCloseRef = useRef(onClose);
  const closeEnabledRef = useRef(closeEnabled);

  useEffect(() => {
    onCloseRef.current = onClose;
    closeEnabledRef.current = closeEnabled;
  }, [closeEnabled, onClose]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const returnTarget =
      returnFocusRef?.current ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    const fallbackTarget = fallbackFocusRef?.current ?? null;
    const focusable = () =>
      dialog
        ? Array.from(
            dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
          )
        : [];

    const requestedInitial = initialFocusRef?.current;
    const initialTarget =
      requestedInitial?.matches(FOCUSABLE_SELECTOR)
        ? requestedInitial
        : (focusable()[0] ?? dialog);
    initialTarget?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && closeEnabledRef.current) {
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
      const focusTarget = returnTarget?.isConnected
        ? returnTarget
        : fallbackTarget?.isConnected
          ? fallbackTarget
          : null;
      focusTarget?.focus();
    };
  }, [
    dialogRef,
    fallbackFocusRef,
    initialFocusRef,
    open,
    returnFocusRef,
  ]);
}
