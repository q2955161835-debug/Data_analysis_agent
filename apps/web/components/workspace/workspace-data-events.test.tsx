import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { WorkspaceLayout } from "./workspace-layout";

const USER = {
  id: 4,
  email: "analyst@example.com",
  display_name: "Analyst",
  plan_code: "pro",
};
const USAGE = {
  plan_code: "pro",
  llm_tokens_used: 1,
  llm_tokens_budget: 10,
  sandbox_seconds_used: 2,
  sandbox_seconds_budget: 20,
};
const CONVERSATION_A = {
  id: 17,
  project_id: 7,
  mode: "pro" as const,
  state: "active",
  title: "Project A conversation",
  needs_human: false,
  parent_conversation_id: null,
  fork_message_id: null,
};
const MESSAGE_A = {
  id: 170,
  role: "assistant" as const,
  content: "Project A message",
  meta: "{}",
  created_at: "2026-07-29T00:00:00Z",
};

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.setItem("language", "en");
});

describe("workspace data event ownership", () => {
  it("drops project A events immediately and ignores its late load after switching to B", async () => {
    let resolveA!: (response: Response) => void;
    const executionA = {
      id: 71,
      code: "A evidence",
      stdout: "",
      stderr: "",
      images: [],
      status: "ok",
      duration_ms: 70,
      created_at: "2026-07-29T00:01:00Z",
    };
    const executionB = {
      id: 81,
      code: "B evidence",
      stdout: "",
      stderr: "",
      images: [],
      status: "ok",
      duration_ms: 80,
      created_at: "2026-07-29T00:02:00Z",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/projects/7/executions")) {
          return new Promise<Response>((resolve) => {
            resolveA = resolve;
          });
        }
        if (url.endsWith("/api/projects/8/executions")) {
          return Promise.resolve(jsonResponse([executionB]));
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );

    function Harness() {
      const [projectId, setProjectId] = useState(7);
      return (
        <>
          <button type="button" onClick={() => setProjectId(8)}>
            Switch to project B
          </button>
          <WorkspaceLayout
            data={{
              user: USER,
              usage: USAGE,
              project: {
                id: projectId,
                name: projectId === 7 ? "Project A" : "Project B",
                business_line: "survey",
                status: "active",
              },
              conversations: projectId === 7 ? [CONVERSATION_A] : [],
            }}
            selectedId={CONVERSATION_A.id}
            selectedConversation={CONVERSATION_A}
            messagesConversationId={CONVERSATION_A.id}
            messages={[MESSAGE_A]}
            messagesLoading={false}
            messageError={null}
            actionError={null}
            modeOpen={false}
            createPending={false}
            onSelect={vi.fn()}
            onMessagesChange={vi.fn()}
            onConversationChange={vi.fn()}
            onFork={vi.fn()}
            onOpenMode={vi.fn()}
            onCloseMode={vi.fn()}
            onCreate={vi.fn()}
          />
        </>
      );
    }

    const user = userEvent.setup();
    renderWithProviders(<Harness />);
    const pulse = screen.getByRole("region", { name: "Data Pulse" });
    expect(within(pulse).getByText("Project A message")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Executions" }));
    await user.click(screen.getByRole("button", { name: "Switch to project B" }));

    expect(await within(pulse).findByText(/ok · 80 ms/)).toBeVisible();
    expect(within(pulse).queryByText("Project A message")).toBeNull();
    expect(within(pulse).queryByText(/70 ms/)).toBeNull();

    await act(async () => {
      resolveA(jsonResponse([executionA]));
    });
    expect(within(pulse).queryByText(/70 ms/)).toBeNull();
    expect(within(pulse).getByText(/ok · 80 ms/)).toBeVisible();
  });
});
