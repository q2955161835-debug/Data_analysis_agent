import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
