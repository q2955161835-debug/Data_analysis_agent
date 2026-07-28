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
        executions={[
          {
            id: 8,
            code: "print(1)",
            stdout: "1",
            stderr: "",
            images: [],
            status: "ok",
            duration_ms: 250,
            created_at: "2026-07-28T11:00:00Z",
          },
          {
            id: 9,
            code: "print(2)",
            stdout: "2",
            stderr: "",
            images: [],
            status: "ok",
            duration_ms: 100,
            created_at: "invalid",
          },
        ]}
        deliverables={[
          {
            id: 4,
            project_id: 7,
            kind: "report_docx",
            filename: "report.docx",
            version: 2,
            note: "",
            created_at: "2026-07-28T12:00:00Z",
          },
        ]}
      />,
    );

    const pulse = await screen.findByRole("region", { name: "数据脉冲" });
    const events = within(pulse).getAllByRole("listitem");
    expect(events).toHaveLength(4);
    expect(events[0]).toHaveTextContent("report.docx");
    expect(events[1]).toHaveTextContent("ok");
    expect(events[1]).toHaveTextContent("250 ms");
    expect(events[2]).toHaveTextContent(malicious);
    expect(events[3]).toHaveTextContent("Earlier evidence");
    expect(within(pulse).queryByText("No trustworthy time")).toBeNull();
    expect(within(pulse).queryByRole("img")).toBeNull();
    expect(
      within(pulse).getByText(/当前已加载且带真实时间戳的消息、执行与交付物/),
    ).toBeVisible();
    expect(within(pulse).queryByText(/完整审计/)).not.toBeNull();
  });

  it("shows a truthful empty state when no timestamped event is loaded", async () => {
    renderWithProviders(<DataPulse messages={[]} />);

    expect(await screen.findByText("暂无真实事件")).toBeVisible();
    expect(screen.getByText(/发送消息后/)).toBeVisible();
  });
});
