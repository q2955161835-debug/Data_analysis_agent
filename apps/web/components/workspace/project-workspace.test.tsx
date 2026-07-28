import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { ProjectWorkspace } from "./project-workspace";

const PROJECT = {
  id: 7,
  name: "Customer pulse",
  business_line: "survey",
  status: "active",
};

const ROOT = {
  id: 1,
  project_id: 7,
  mode: "service",
  state: "greeting",
  title: "Discovery",
  needs_human: false,
  parent_conversation_id: null,
  fork_message_id: null,
};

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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.setItem("language", "zh-CN");
});

describe("ProjectWorkspace", () => {
  it("loads real data, preserves the current conversation across preferences, and creates a service conversation", async () => {
    const created = {
      ...ROOT,
      id: 8,
      title: "新对话",
    };
    const fetchMock = vi.fn().mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) return jsonResponse(USAGE);
        if (url.endsWith("/api/me")) return jsonResponse(USER);
        if (url.endsWith("/api/projects/7")) return jsonResponse(PROJECT);
        if (
          url.endsWith("/api/projects/7/conversations") &&
          init?.method === "POST"
        ) {
          return jsonResponse(created, 201);
        }
        if (url.endsWith("/api/projects/7/conversations")) {
          return jsonResponse([ROOT]);
        }
        if (url.endsWith("/api/conversations/1/messages")) {
          return jsonResponse([
            {
              id: 22,
              role: "assistant",
              content: "What outcome do you need?",
              meta: "{}",
              created_at: "2026-07-28T10:00:00Z",
            },
          ]);
        }
        if (url.endsWith("/api/conversations/8/messages")) {
          return jsonResponse([]);
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithProviders(<ProjectWorkspace projectId={7} />);

    expect(await screen.findByRole("heading", { name: "Customer pulse" })).toBeVisible();
    expect(
      await within(
        screen.getByRole("region", { name: "分析对话" }),
      ).findByText("What outcome do you need?"),
    ).toBeVisible();
    expect(screen.getByRole("region", { name: "数据脉冲" })).toHaveTextContent(
      "What outcome do you need?",
    );

    await user.selectOptions(
      screen.getByRole("combobox", { name: "主题" }),
      "light",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "语言" }),
      "en",
    );
    expect(
      screen.getByRole("region", { name: "Analysis conversation" }),
    ).toHaveTextContent("Discovery");
    expect(
      within(
        screen.getByRole("region", { name: "Analysis conversation" }),
      ).getByText("What outcome do you need?"),
    ).toBeVisible();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Language" }),
      "zh-CN",
    );

    await user.click(screen.getByRole("button", { name: "新对话" }));
    const dialog = screen.getByRole("dialog", { name: "选择对话模式" });
    await user.click(
      within(dialog).getByRole("button", { name: /客服模式/ }),
    );

    expect(
      within(screen.getByRole("tree", { name: "会话分支" })).getByRole(
        "button",
        { name: /新对话/ },
      ),
    ).toBeVisible();
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([input, init]) =>
          String(input).endsWith("/api/projects/7/conversations") &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
        mode: "service",
      });
    });
    expect(await screen.findByText("暂无真实事件")).toBeVisible();
  });
});
