import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { AnalysisPanel } from "./AnalysisPanel";
import { ExecutionPanel } from "./ExecutionPanel";
import { FilesPanel } from "./FilesPanel";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const execution = (id: number, code: string, projectTime: string) => ({
  id,
  code,
  stdout: code,
  stderr: "",
  images: [],
  status: "ok",
  duration_ms: 50,
  created_at: projectTime,
});

const analysis = (filename: string, id: number) => ({
  summary: { profile: null, alpha: null },
  warnings: [],
  deliverable: {
    id,
    project_id: id,
    kind: "report_docx",
    filename,
    version: 1,
    note: "",
    created_at: "2026-07-29T00:00:00Z",
  },
});

beforeEach(() => {
  localStorage.setItem("language", "en");
});

describe("data panel project isolation", () => {
  it("ignores an old execution success and its finally while project B is running", async () => {
    let resolveA!: (response: Response) => void;
    let resolveB!: (response: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST" && url.includes("/projects/7/")) {
          return new Promise<Response>((resolve) => {
            resolveA = resolve;
          });
        }
        if (init?.method === "POST" && url.includes("/projects/8/")) {
          return new Promise<Response>((resolve) => {
            resolveB = resolve;
          });
        }
        if (url.endsWith("/api/projects/7/executions")) {
          return Promise.resolve(jsonResponse([]));
        }
        if (url.endsWith("/api/projects/8/executions")) {
          return Promise.resolve(jsonResponse([]));
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    function Harness() {
      const [projectId, setProjectId] = useState(7);
      return (
        <>
          <button type="button" onClick={() => setProjectId(8)}>
            Open project B
          </button>
          <ExecutionPanel projectId={projectId} />
        </>
      );
    }

    const user = userEvent.setup();
    renderWithProviders(<Harness />);
    await screen.findByText("No executions yet");
    const code = screen.getByRole("textbox", { name: "Python code" });
    await user.clear(code);
    await user.type(code, "A pending");
    await user.click(screen.getByRole("button", { name: "Run code" }));

    await user.click(screen.getByRole("button", { name: "Open project B" }));
    await screen.findByText("No executions yet");
    const codeB = screen.getByRole("textbox", { name: "Python code" });
    expect(codeB).toHaveValue("print('hello')");
    await user.clear(codeB);
    await user.type(codeB, "B pending");
    await user.click(screen.getByRole("button", { name: "Run code" }));

    await act(async () => {
      resolveA(
        jsonResponse(
          execution(71, "A late result", "2026-07-29T00:01:00Z"),
          201,
        ),
      );
    });
    expect(screen.queryByText("A late result")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Running…" }),
    ).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolveB(
        jsonResponse(
          execution(81, "B result", "2026-07-29T00:02:00Z"),
          201,
        ),
      );
    });
    expect(
      await screen.findByText("B result", { selector: "code" }),
    ).toBeVisible();
  });

  it("ignores an old upload error and its finally while project B is uploading", async () => {
    let resolveA!: (response: Response) => void;
    let resolveB!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (init?.method === "POST" && url.includes("/projects/7/")) {
            return new Promise<Response>((resolve) => {
              resolveA = resolve;
            });
          }
          if (init?.method === "POST" && url.includes("/projects/8/")) {
            return new Promise<Response>((resolve) => {
              resolveB = resolve;
            });
          }
          if (url.endsWith("/files")) return Promise.resolve(jsonResponse([]));
          throw new Error(`Unexpected URL: ${url}`);
        },
      ),
    );

    function Harness() {
      const [projectId, setProjectId] = useState(7);
      return (
        <>
          <button type="button" onClick={() => setProjectId(8)}>
            Open project B
          </button>
          <FilesPanel projectId={projectId} />
        </>
      );
    }

    const user = userEvent.setup();
    renderWithProviders(<Harness />);
    await screen.findByText("No uploaded files");
    await user.upload(
      screen.getByLabelText("Choose file"),
      new File(["a"], "a.csv"),
    );
    await user.click(screen.getByRole("button", { name: "Upload file" }));

    await user.click(screen.getByRole("button", { name: "Open project B" }));
    await screen.findByText("No uploaded files");
    await user.upload(
      screen.getByLabelText("Choose file"),
      new File(["b"], "b.csv"),
    );
    await user.click(screen.getByRole("button", { name: "Upload file" }));

    await act(async () => {
      resolveA(
        jsonResponse({ detail: "服务暂时不可用，请稍后重试" }, 503),
      );
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Uploading…" }),
    ).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolveB(jsonResponse({ filename: "b.csv", size: 1 }, 201));
    });
    expect(await screen.findByText("b.csv")).toBeVisible();
  });

  it("ignores an old analysis success and its finally while project B is analyzing", async () => {
    let resolveA!: (response: Response) => void;
    let resolveB!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (init?.method === "POST" && url.includes("/projects/7/")) {
            return new Promise<Response>((resolve) => {
              resolveA = resolve;
            });
          }
          if (init?.method === "POST" && url.includes("/projects/8/")) {
            return new Promise<Response>((resolve) => {
              resolveB = resolve;
            });
          }
          if (url.endsWith("/api/projects/7/files")) {
            return Promise.resolve(
              jsonResponse([{ filename: "a.csv", size: 1 }]),
            );
          }
          if (url.endsWith("/api/projects/8/files")) {
            return Promise.resolve(
              jsonResponse([{ filename: "b.csv", size: 1 }]),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
      ),
    );

    function Harness() {
      const [projectId, setProjectId] = useState(7);
      return (
        <>
          <button type="button" onClick={() => setProjectId(8)}>
            Open project B
          </button>
          <AnalysisPanel projectId={projectId} />
        </>
      );
    }

    const user = userEvent.setup();
    renderWithProviders(<Harness />);
    await screen.findByRole("option", { name: "a.csv" });
    await user.type(
      screen.getByRole("textbox", {
        name: "Likert items (comma or newline separated)",
      }),
      "a1,a2",
    );
    await user.click(screen.getByRole("button", { name: "Run analysis" }));

    await user.click(screen.getByRole("button", { name: "Open project B" }));
    await screen.findByRole("option", { name: "b.csv" });
    expect(
      screen.getByRole("textbox", {
        name: "Likert items (comma or newline separated)",
      }),
    ).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Run analysis" }));

    await act(async () => {
      resolveA(jsonResponse(analysis("a-late.docx", 7)));
    });
    expect(screen.queryByText("a-late.docx")).toBeNull();
    expect(screen.getByTestId("analysis-panel")).toHaveAttribute(
      "data-analysis-state",
      "loading",
    );

    await act(async () => {
      resolveB(jsonResponse(analysis("b.docx", 8)));
    });
    expect(await screen.findByText("b.docx")).toBeVisible();
  });
});
