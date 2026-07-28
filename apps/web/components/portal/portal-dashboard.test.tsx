import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { PortalDashboard } from "./portal-dashboard";

const USER = {
  id: 4,
  email: "analyst@example.com",
  display_name: "Analyst",
  plan_code: "pro",
};

const USAGE = {
  plan_code: "pro",
  llm_tokens_used: 1200,
  llm_tokens_budget: 8000,
  sandbox_seconds_used: 90,
  sandbox_seconds_budget: 600,
};

const PROJECT = {
  id: 7,
  name: "Customer pulse",
  business_line: "survey",
  status: "active",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.setItem("language", "zh-CN");
  localStorage.setItem("theme", "dark");
});

describe("PortalDashboard", () => {
  it("loads real projects in a table with account and dual-track usage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) return jsonResponse(USAGE);
        if (url.endsWith("/api/me")) return jsonResponse(USER);
        if (url.endsWith("/api/projects")) return jsonResponse([PROJECT]);
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );

    renderWithProviders(<PortalDashboard />);

    expect(await screen.findByRole("table", { name: "项目" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "Customer pulse" })).toBeVisible();
    expect(screen.getByText("analyst@example.com")).toBeVisible();
    expect(screen.getByText("1,200 / 8,000")).toBeVisible();
    expect(screen.getByText("90 / 600")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Customer pulse" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/最近更新/)).not.toBeInTheDocument();
  });

  it("creates a project from the right drawer and preserves form state across preferences", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/api/me/usage")) return jsonResponse(USAGE);
          if (url.endsWith("/api/me")) return jsonResponse(USER);
          if (url.endsWith("/api/projects") && init?.method === "POST") {
            return jsonResponse(
              {
                id: 11,
                name: "Enterprise watch",
                business_line: "enterprise",
                status: "active",
              },
              201,
            );
          }
          if (url.endsWith("/api/projects")) return jsonResponse([PROJECT]);
          throw new Error(`Unexpected URL: ${url}`);
        },
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithProviders(<PortalDashboard />);
    await screen.findByRole("table", { name: "项目" });
    const trigger = screen.getByRole("button", { name: "新建项目" });
    await user.click(trigger);

    const name = screen.getByRole("textbox", { name: "项目名称" });
    await user.type(name, "Enterprise watch");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "业务线" }),
      "enterprise",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "主题" }),
      "light",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "语言" }),
      "en",
    );

    const dialog = screen.getByRole("dialog", { name: "Create project" });
    expect(dialog).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Project name" })).toHaveValue(
      "Enterprise watch",
    );
    expect(
      screen.getByRole("combobox", { name: "Business line" }),
    ).toHaveValue("enterprise");

    await user.click(
      within(dialog).getByRole("button", { name: "Create project" }),
    );
    expect(
      await screen.findByRole("cell", { name: "Enterprise watch" }),
    ).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    const post = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).endsWith("/api/projects") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      name: "Enterprise watch",
      business_line: "enterprise",
    });
    await waitFor(() =>
      expect(document.documentElement).toHaveAttribute("data-theme", "light"),
    );
  });

  it("restores focus to the empty-state opener that opened the drawer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) return jsonResponse(USAGE);
        if (url.endsWith("/api/me")) return jsonResponse(USER);
        if (url.endsWith("/api/projects")) return jsonResponse([]);
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    const user = userEvent.setup();

    renderWithProviders(<PortalDashboard />);
    const openers = await screen.findAllByRole("button", {
      name: "新建项目",
    });
    expect(openers).toHaveLength(2);

    const emptyStateOpener = openers[1];
    await user.click(emptyStateOpener);
    await user.click(
      within(screen.getByRole("dialog", { name: "新建项目" })).getByRole(
        "button",
        { name: "取消" },
      ),
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emptyStateOpener).toHaveFocus();
  });
});
