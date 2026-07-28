import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { DataPulse } from "./data-pulse";

beforeEach(() => {
  localStorage.setItem("language", "zh-CN");
});

describe("DataPulse", () => {
  it("orders only loaded messages with real timestamps and renders content as text", async () => {
    const malicious = '<img src=x onerror="window.pwned=true">';
    renderWithProviders(
      <DataPulse
        messages={[
          {
            id: 1,
            role: "user",
            content: "Earlier evidence",
            meta: "{}",
            created_at: "2026-07-28T09:00:00Z",
          },
          {
            id: 2,
            role: "assistant",
            content: malicious,
            meta: "{}",
            created_at: "2026-07-28T10:00:00Z",
          },
          {
            id: 3,
            role: "assistant",
            content: "No trustworthy time",
            meta: "{}",
            created_at: "",
          },
        ]}
      />,
    );

    const pulse = await screen.findByRole("region", { name: "数据脉冲" });
    const events = within(pulse).getAllByRole("listitem");
    expect(events[0]).toHaveTextContent(malicious);
    expect(events[1]).toHaveTextContent("Earlier evidence");
    expect(within(pulse).queryByText("No trustworthy time")).toBeNull();
    expect(within(pulse).queryByRole("img")).toBeNull();
    expect(
      within(pulse).getByText(/仅包含当前已加载且带时间戳的消息/),
    ).toBeVisible();
    expect(within(pulse).queryByText(/完整审计/)).not.toBeNull();
  });

  it("shows a truthful empty state when no timestamped event is loaded", async () => {
    renderWithProviders(<DataPulse messages={[]} />);

    expect(await screen.findByText("暂无真实事件")).toBeVisible();
    expect(screen.getByText(/发送消息后/)).toBeVisible();
  });
});
