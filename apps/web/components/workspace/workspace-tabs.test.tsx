import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { ProjectWorkspace } from "./project-workspace";

const responses: Record<string, unknown> = {
  "/api/me": {
    id: 4,
    email: "analyst@example.com",
    display_name: "Analyst",
    plan_code: "pro",
  },
  "/api/me/usage": {
    plan_code: "pro",
    llm_tokens_used: 12,
    llm_tokens_budget: 100,
    sandbox_seconds_used: 3,
    sandbox_seconds_budget: 20,
  },
  "/api/projects/7": {
    id: 7,
    name: "Customer pulse",
    business_line: "survey",
    status: "active",
  },
  "/api/projects/7/conversations": [],
  "/api/projects/7/files": [],
};

beforeEach(() => {
  localStorage.setItem("language", "zh-CN");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((input: string | URL | Request) => {
      const pathname = new URL(String(input)).pathname;
      const body = responses[pathname];
      if (body === undefined) throw new Error(`Unexpected URL: ${pathname}`);
      return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});

describe("workspace tabs", () => {
  it("keeps the selected panel while theme and language preferences change", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProjectWorkspace projectId={7} />);

    const tabs = await screen.findByRole("tablist", {
      name: "项目工作区",
    });
    const filesTab = within(tabs).getByRole("tab", { name: "文件" });
    await user.click(filesTab);
    expect(filesTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "文件" })).toBeVisible();
    expect(await screen.findByRole("table", { name: "文件目录" })).toBeVisible();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "主题" }),
      "light",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "语言" }),
      "en",
    );

    const englishTabs = screen.getByRole("tablist", {
      name: "Project workspace",
    });
    expect(
      within(englishTabs).getByRole("tab", { name: "Files" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Files" })).toBeVisible();
  });
});
