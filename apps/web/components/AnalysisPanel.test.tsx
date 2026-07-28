import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsControls } from "@/components/settings-controls";
import { renderWithProviders } from "@/tests/render-with-providers";

import { AnalysisPanel } from "./AnalysisPanel";

const setOption = vi.fn();
vi.mock("echarts", () => ({
  init: vi.fn(() => ({
    setOption,
    resize: vi.fn(),
    dispose: vi.fn(),
  })),
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.setItem("language", "en");
  setOption.mockClear();
});

describe("AnalysisPanel", () => {
  it("preserves form input across preferences and handles loading plus a nullable summary", async () => {
    let resolveAnalysis!: (response: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/projects/7/files")) {
          return Promise.resolve(
            jsonResponse([{ filename: "survey.csv", size: 200 }]),
          );
        }
        if (
          url.endsWith("/api/projects/7/analyses/survey") &&
          init?.method === "POST"
        ) {
          return new Promise<Response>((resolve) => {
            resolveAnalysis = resolve;
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <SettingsControls />
        <AnalysisPanel projectId={7} />
      </>,
    );

    await screen.findByRole("option", { name: "survey.csv" });
    const likert = screen.getByRole("textbox", {
      name: "Likert items (comma or newline separated)",
    });
    await user.type(likert, "q1, q2");
    await user.type(
      screen.getByRole("textbox", {
        name: "Independent variables (comma or newline separated)",
      }),
      "age\nincome",
    );
    await user.type(
      screen.getByRole("textbox", {
        name: "Dependent variable (one value)",
      }),
      "score",
    );
    await user.type(
      screen.getByRole("textbox", {
        name: "Grouping variables (comma or newline separated)",
      }),
      "region，segment",
    );

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Theme" }),
      "light",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Language" }),
      "zh-CN",
    );
    expect(
      screen.getByRole("textbox", { name: "量表题项（逗号或换行分隔）" }),
    ).toHaveValue("q1, q2");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "语言" }),
      "en",
    );

    await user.click(screen.getByRole("button", { name: "Run analysis" }));
    expect(screen.getByTestId("analysis-panel")).toHaveAttribute(
      "data-analysis-state",
      "loading",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Analyzing data and generating the report",
    );

    await act(async () => {
      resolveAnalysis(
        jsonResponse({
          summary: {
            profile: null,
            alpha: null,
            descriptives: null,
            group_tests: null,
            correlations: null,
            regression: null,
          },
          warnings: [],
          deliverable: {
            id: 3,
            project_id: 7,
            kind: "report_docx",
            filename: "survey-report-v1.docx",
            version: 1,
            note: "",
            created_at: "2026-07-28T12:00:00Z",
          },
        }),
      );
    });

    expect(await screen.findByText(/report was generated/i)).toBeVisible();
    expect(screen.getByTestId("analysis-panel")).toHaveAttribute(
      "data-analysis-state",
      "real",
    );
    expect(screen.getAllByTestId("chart-empty")).toHaveLength(4);
    expect(screen.getAllByText("survey.csv")).toHaveLength(2);
    expect(screen.getByText("survey-report-v1.docx")).toBeVisible();
    const post = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).endsWith("/api/projects/7/analyses/survey") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({
      filename: "survey.csv",
      likert_items: ["q1", "q2"],
      ivs: ["age", "income"],
      dv: "score",
      group_cols: ["region", "segment"],
    });
  });

  it("plots only finite values from a real response and renders warnings as text", async () => {
    const malicious = '<img src=x onerror="window.pwned=true">';
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/api/projects/7/files")) {
            return Promise.resolve(
              jsonResponse([{ filename: "survey.csv", size: 200 }]),
            );
          }
          if (
            url.endsWith("/api/projects/7/analyses/survey") &&
            init?.method === "POST"
          ) {
            return Promise.resolve(
              jsonResponse({
                summary: {
                  profile: { n_rows: 120, n_cols: 5, columns: [] },
                  alpha: 0.84,
                  descriptives: [],
                  group_tests: [],
                  correlations: [
                    { x: "age", y: "score", r: 0.42, p: 0.01 },
                    { x: "income", y: "score", r: null, p: null },
                  ],
                  regression: {
                    n: 120,
                    r2: 0.3,
                    adj_r2: 0.28,
                    f_p: 0.01,
                    coefs: [
                      { name: "age", coef: 1.2, se: 0.3, t: 4, p: 0.01, vif: 1 },
                      { name: "income", coef: null, se: null, t: null, p: null, vif: null },
                    ],
                  },
                },
                warnings: [malicious],
                deliverable: {
                  id: 4,
                  project_id: 7,
                  kind: "report_docx",
                  filename: "real.docx",
                  version: 2,
                  note: "generated",
                  created_at: "2026-07-28T12:00:00Z",
                },
              }),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<AnalysisPanel projectId={7} />);
    await screen.findByRole("option", { name: "survey.csv" });
    await user.click(screen.getByRole("button", { name: "Run analysis" }));

    expect(await screen.findByText(malicious)).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getAllByTestId("chart-real")).toHaveLength(4);
    await waitFor(() => expect(setOption).toHaveBeenCalledTimes(4));
    expect(JSON.stringify(setOption.mock.calls)).not.toContain("NaN");
    expect(
      setOption.mock.calls.every(
        ([option]) =>
          (option as { textStyle?: { color?: string } }).textStyle?.color,
      ),
    ).toBe(true);

    const detailSummaries = screen.getAllByText("Data details", {
      selector: "summary",
    });
    expect(detailSummaries).toHaveLength(4);
    detailSummaries[0].focus();
    await user.keyboard("{Enter}");
    expect(detailSummaries[0]).toHaveFocus();
    expect(detailSummaries[0].closest("details")).toHaveAttribute("open");
    await user.tab();
    expect(
      screen.getByLabelText("Reliability: α 0.84 · scale 0–1"),
    ).toHaveFocus();

    const reliability = screen
      .getByRole("heading", { name: "Reliability" })
      .closest("article");
    expect(reliability).toHaveTextContent("0.84");
    expect(reliability).toHaveTextContent("0–1");

    const relations = screen
      .getByRole("heading", { name: "Variable relationships" })
      .closest("article");
    expect(relations).toHaveTextContent("age → score");
    expect(relations).toHaveTextContent("r 0.42");
    expect(relations).toHaveTextContent("p 0.01");

    const correlations = screen
      .getByRole("heading", { name: "Correlation matrix" })
      .closest("article");
    expect(correlations).toHaveTextContent("age × score");
    expect(correlations).toHaveTextContent("r 0.42");
    await user.click(detailSummaries[2]);
    detailSummaries[2].focus();
    await user.tab();
    expect(
      screen.getByLabelText(
        "Correlation matrix: age × score · r 0.42 · p 0.01",
      ),
    ).toHaveFocus();

    const regression = screen
      .getByRole("heading", { name: "Regression coefficients" })
      .closest("article");
    expect(regression).toHaveTextContent("R² 0.3");
    expect(regression).toHaveTextContent("age");
    expect(regression).toHaveTextContent("coefficient 1.2");
    expect(regression).toHaveTextContent("p 0.01");
    await user.click(detailSummaries[3]);
    detailSummaries[3].focus();
    await user.tab();
    await user.tab();
    expect(
      screen.getByLabelText(
        "Regression coefficients: age · coefficient 1.2 · p 0.01",
      ),
    ).toHaveFocus();
  });

  it("shows a localized error state when the survey request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/api/projects/7/files")) {
            return Promise.resolve(
              jsonResponse([{ filename: "survey.csv", size: 200 }]),
            );
          }
          if (init?.method === "POST") {
            return Promise.resolve(
              jsonResponse({ detail: "服务暂时不可用，请稍后重试" }, 503),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<AnalysisPanel projectId={7} />);
    await screen.findByRole("option", { name: "survey.csv" });
    await user.click(screen.getByRole("button", { name: "Run analysis" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The service is temporarily unavailable",
    );
    expect(screen.getByTestId("analysis-panel")).toHaveAttribute(
      "data-analysis-state",
      "error",
    );
  });

  it("shows safe dynamic missing-column details with actionable copy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/api/projects/7/files")) {
            return Promise.resolve(
              jsonResponse([{ filename: "survey.csv", size: 200 }]),
            );
          }
          if (init?.method === "POST") {
            return Promise.resolve(
              jsonResponse(
                { detail: "以下列在数据中不存在：satisfaction, region" },
                422,
              ),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<AnalysisPanel projectId={7} />);
    await screen.findByRole("option", { name: "survey.csv" });
    await user.click(screen.getByRole("button", { name: "Run analysis" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "These columns are missing from the data file. Check the column names: satisfaction, region",
    );
  });
});
