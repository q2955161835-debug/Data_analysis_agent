"use client";

import { X } from "lucide-react";
import { useEffect, useId, type ReactNode } from "react";

import { IconButton } from "./icon-button";

type DrawerProps = {
  open: boolean;
  title: string;
  closeLabel: string;
  backdropCloseLabel: string;
  onClose: () => void;
  children: ReactNode;
};

export function Drawer({
  open,
  title,
  closeLabel,
  backdropCloseLabel,
  onClose,
  children,
}: DrawerProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open]);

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
        className="ui-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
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
