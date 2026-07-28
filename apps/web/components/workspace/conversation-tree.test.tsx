import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { ConversationTree } from "./conversation-tree";

const ROOT = {
  id: 1,
  project_id: 7,
  mode: "service" as const,
  state: "greeting",
  title: "Discovery",
  needs_human: false,
  parent_conversation_id: null,
  fork_message_id: null,
};

const CHILD = {
  ...ROOT,
  id: 2,
  mode: "pro" as const,
  title: "Branch hypothesis",
  parent_conversation_id: 1,
  fork_message_id: 40,
};

beforeEach(() => {
  localStorage.setItem("language", "zh-CN");
});

describe("ConversationTree", () => {
  it("renders parent fields as connected nodes and switches the selected branch", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <ConversationTree
        conversations={[ROOT, CHILD]}
        selectedId={1}
        onSelect={onSelect}
      />,
    );

    expect(await screen.findByRole("tree", { name: "会话分支" })).toBeVisible();
    const connector = screen.getByTestId("conversation-connector-2");
    expect(connector.tagName.toLowerCase()).toBe("svg");
    expect(connector).toHaveAttribute("data-parent-id", "1");
    expect(connector.querySelector("path")).not.toBeNull();
    expect(screen.getByText("专业模式")).toBeVisible();
    const items = screen.getAllByRole("treeitem");
    expect(items[0]).toHaveAttribute("aria-selected", "true");
    expect(items[1]).toHaveAttribute("aria-selected", "false");

    await user.click(
      screen.getByRole("button", { name: /Branch hypothesis/ }),
    );
    expect(onSelect).toHaveBeenCalledWith(2);
  });
});
