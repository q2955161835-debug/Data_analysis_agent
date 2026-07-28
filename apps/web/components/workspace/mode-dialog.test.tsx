import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { ModeDialog } from "./mode-dialog";

beforeEach(() => {
  localStorage.setItem("language", "en");
});

describe("ModeDialog pending focus", () => {
  it("keeps focus on the dialog and ignores Tab and Escape when every control is disabled", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      const openerRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button
            ref={openerRef}
            type="button"
            onClick={() => setOpen(true)}
          >
            Open pending dialog
          </button>
          <ModeDialog
            open={open}
            title="Create branch"
            description="Pending branch request"
            pending
            pendingLabel="Creating branch…"
            returnFocusRef={openerRef}
            onChoose={vi.fn()}
            onClose={() => setOpen(false)}
          />
        </>
      );
    }

    const user = userEvent.setup();
    renderWithProviders(<Harness />);
    await user.click(
      await screen.findByRole("button", { name: "Open pending dialog" }),
    );

    const dialog = screen.getByRole("dialog", { name: "Create branch" });
    expect(dialog).toHaveAttribute("tabindex", "-1");
    expect(dialog).toHaveFocus();
    await user.tab();
    expect(dialog).toHaveFocus();
    await user.tab({ shift: true });
    expect(dialog).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(dialog).toBeVisible();
    expect(dialog).toHaveFocus();
  });
});
