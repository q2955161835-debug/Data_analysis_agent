import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  Button,
  DataTable,
  Drawer,
  EmptyState,
  ErrorState,
  IconButton,
  Select,
  Status,
} from "./index";

describe("shared UI primitives", () => {
  it("exposes busy and icon-only controls accessibly", () => {
    render(
      <>
        <Button pending>Save</Button>
        <IconButton label="Open settings" icon={<span aria-hidden>icon</span>} />
      </>,
    );

    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Open settings" }),
    ).toHaveAttribute("title", "Open settings");
  });

  it("keeps native selection semantics and a visible label", () => {
    render(
      <Select
        label="Theme"
        value="dark"
        onChange={() => {}}
        options={[
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ]}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Theme" })).toHaveValue("dark");
  });

  it("renders a labelled drawer and closes it from a keyboard-accessible button", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <Drawer
        open
        title="创建项目"
        closeLabel="关闭"
        backdropCloseLabel="关闭抽屉背景"
        onClose={onClose}
      >
        Drawer content
      </Drawer>,
    );

    expect(screen.getByRole("dialog", { name: "创建项目" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "关闭抽屉背景" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("contains focus, supports Escape, and restores the drawer trigger", async () => {
    function DrawerHarness() {
      const [open, setOpen] = useState(false);
      const [preference, setPreference] = useState("dark");
      const triggerRef = useRef<HTMLButtonElement>(null);
      const initialFocusRef = useRef<HTMLInputElement>(null);
      return (
        <>
          <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
            Create project
          </button>
          <Drawer
            open={open}
            title="Create project"
            closeLabel="Close"
            backdropCloseLabel="Close drawer backdrop"
            onClose={() => setOpen(false)}
            initialFocusRef={initialFocusRef}
            returnFocusRef={triggerRef}
          >
            <input ref={initialFocusRef} aria-label="Project name" />
            <button
              type="button"
              onClick={() =>
                setPreference((value) => (value === "dark" ? "light" : "dark"))
              }
            >
              Preference {preference}
            </button>
            <button type="button">Save project</button>
          </Drawer>
        </>
      );
    }

    const user = userEvent.setup();
    render(<DrawerHarness />);

    const trigger = screen.getByRole("button", { name: "Create project" });
    await user.click(trigger);
    expect(screen.getByRole("textbox", { name: "Project name" })).toHaveFocus();

    const preference = screen.getByRole("button", {
      name: "Preference dark",
    });
    await user.click(preference);
    expect(
      screen.getByRole("button", { name: "Preference light" }),
    ).toHaveFocus();

    screen.getByRole("button", { name: "Save project" }).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Save project" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("gives multiple empty states unique accessible heading relationships", () => {
    render(
      <>
        <EmptyState title="No projects" />
        <EmptyState title="No messages" />
      </>,
    );

    const regions = screen.getAllByRole("region");
    const labelledBy = regions.map((region) =>
      region.getAttribute("aria-labelledby"),
    );
    expect(labelledBy[0]).toBeTruthy();
    expect(labelledBy[1]).toBeTruthy();
    expect(labelledBy[0]).not.toBe(labelledBy[1]);
  });

  it("pairs status, empty, and error states with explicit text and recovery", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();
    render(
      <>
        <Status tone="success">Completed</Status>
        <EmptyState title="No projects" description="Create one to begin." />
        <ErrorState title="Could not load" actionLabel="Retry" onRetry={retry} />
      </>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Completed");
    expect(screen.getByText("No projects")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("renders table headers and data at the supplied row grain", () => {
    render(
      <DataTable
        caption="Projects"
        rows={[{ id: 9, name: "Customer study", status: "Ready" }]}
        rowKey={(row) => row.id}
        emptyMessage="暂无数据"
        columns={[
          { key: "name", header: "Name", render: (row) => row.name },
          { key: "status", header: "Status", render: (row) => row.status },
        ]}
      />,
    );

    expect(screen.getByRole("table", { name: "Projects" })).toBeVisible();
    expect(screen.getByRole("columnheader", { name: "Name" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "Customer study" })).toBeVisible();
  });
});
