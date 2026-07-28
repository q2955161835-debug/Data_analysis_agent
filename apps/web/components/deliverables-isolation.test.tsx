import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";
import { AppProviders } from "@/components/providers/app-providers";

import { DeliverablesPanel } from "./DeliverablesPanel";

const deliverable = (projectId: number, id: number, filename: string) => ({
  id,
  project_id: projectId,
  kind: "report_docx",
  filename,
  version: 1,
  note: "",
  created_at: "2026-07-29T00:00:00Z",
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  localStorage.setItem("language", "en");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:late-download"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});

describe("DeliverablesPanel project isolation", () => {
  it("clears project A rows on the first B render while B is loading", async () => {
    let resolveB!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/projects/1/deliverables")) {
          return Promise.resolve(
            jsonResponse([deliverable(1, 11, "project-a.docx")]),
          );
        }
        if (url.endsWith("/api/projects/2/deliverables")) {
          return new Promise<Response>((resolve) => {
            resolveB = resolve;
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    const { rerender } = renderWithProviders(
      <DeliverablesPanel projectId={1} />,
    );
    expect(await screen.findByText("project-a.docx")).toBeVisible();

    rerender(
      <AppProviders>
        <DeliverablesPanel projectId={2} />
      </AppProviders>,
    );

    expect(screen.queryByText("project-a.docx")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading deliverables",
    );
    await act(async () => {
      resolveB(jsonResponse([deliverable(2, 21, "project-b.docx")]));
    });
    expect(await screen.findByText("project-b.docx")).toBeVisible();
  });

  it("ignores a slow project A list after project B has loaded", async () => {
    let resolveA!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/projects/1/deliverables")) {
          return new Promise<Response>((resolve) => {
            resolveA = resolve;
          });
        }
        if (url.endsWith("/api/projects/2/deliverables")) {
          return Promise.resolve(
            jsonResponse([deliverable(2, 21, "project-b.docx")]),
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    const { rerender } = renderWithProviders(
      <DeliverablesPanel projectId={1} />,
    );
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    rerender(
      <AppProviders>
        <DeliverablesPanel projectId={2} />
      </AppProviders>,
    );
    expect(await screen.findByText("project-b.docx")).toBeVisible();

    await act(async () => {
      resolveA(jsonResponse([deliverable(1, 11, "late-a.docx")]));
    });

    expect(screen.queryByText("late-a.docx")).toBeNull();
    expect(screen.getByText("project-b.docx")).toBeVisible();
  });

  it("does not save a late project A download or keep B downloading", async () => {
    let resolveDownload!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/projects/1/deliverables")) {
          return Promise.resolve(
            jsonResponse([deliverable(1, 11, "project-a.docx")]),
          );
        }
        if (url.endsWith("/api/projects/2/deliverables")) {
          return Promise.resolve(
            jsonResponse([deliverable(2, 21, "project-b.docx")]),
          );
        }
        if (url.endsWith("/api/projects/1/deliverables/11/download")) {
          return new Promise<Response>((resolve) => {
            resolveDownload = resolve;
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(
      <DeliverablesPanel projectId={1} />,
    );
    await screen.findByText("project-a.docx");
    await user.click(screen.getByRole("button", { name: "Download" }));
    expect(screen.getByRole("button", { name: "Downloading…" })).toBeDisabled();

    rerender(
      <AppProviders>
        <DeliverablesPanel projectId={2} />
      </AppProviders>,
    );
    expect(await screen.findByText("project-b.docx")).toBeVisible();
    expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
    await act(async () => {
      resolveDownload(new Response("late report"));
    });

    expect(click).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not show a late project A download error in project B", async () => {
    let resolveDownload!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/projects/1/deliverables")) {
          return Promise.resolve(
            jsonResponse([deliverable(1, 11, "project-a.docx")]),
          );
        }
        if (url.endsWith("/api/projects/2/deliverables")) {
          return Promise.resolve(
            jsonResponse([deliverable(2, 21, "project-b.docx")]),
          );
        }
        if (url.endsWith("/api/projects/1/deliverables/11/download")) {
          return new Promise<Response>((resolve) => {
            resolveDownload = resolve;
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(
      <DeliverablesPanel projectId={1} />,
    );
    await screen.findByText("project-a.docx");
    await user.click(screen.getByRole("button", { name: "Download" }));
    rerender(
      <AppProviders>
        <DeliverablesPanel projectId={2} />
      </AppProviders>,
    );
    expect(await screen.findByText("project-b.docx")).toBeVisible();

    await act(async () => {
      resolveDownload(
        jsonResponse({ detail: "服务器内部错误，请稍后重试" }, 500),
      );
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
  });
});
