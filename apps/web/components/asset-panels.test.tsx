import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { DeliverablesPanel } from "./DeliverablesPanel";
import { FilesPanel } from "./FilesPanel";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.setItem("language", "en");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:download"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});

describe("FilesPanel", () => {
  it("uploads multipart data and shows only real file fields plus derived type", async () => {
    const malicious = '<img src=x onerror="window.pwned=true">.csv';
    const fetchMock = vi.fn().mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/projects/7/files") && init?.method === "POST") {
          return Promise.resolve(
            jsonResponse({ filename: "responses.xlsx", size: 8192 }, 201),
          );
        }
        if (url.endsWith("/api/projects/7/files")) {
          return Promise.resolve(
            jsonResponse([{ filename: malicious, size: 1024 }]),
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderWithProviders(<FilesPanel projectId={7} />);

    expect(await screen.findByText(malicious)).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("CSV")).toBeVisible();
    expect(screen.queryByText(/created|source|lineage/i)).toBeNull();

    const file = new File(["data"], "responses.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const input = screen.getByLabelText("Choose file") as HTMLInputElement;
    await user.upload(input, file);
    expect(input.files).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Upload file" }));

    expect(await screen.findByText("responses.xlsx")).toBeVisible();
    expect(input).toHaveValue("");
    expect(input.files).toHaveLength(0);
    const post = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).endsWith("/api/projects/7/files") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect((post?.[1] as RequestInit).body).toBeInstanceOf(FormData);
    expect(((post?.[1] as RequestInit).body as FormData).get("file")).toBe(file);
  });
});

describe("DeliverablesPanel", () => {
  it("renders the real version history as text and revokes the download URL", async () => {
    const malicious = '<script>window.pwned=true</script>.docx';
    const fetchMock = vi.fn().mockImplementation(
      (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/projects/7/deliverables")) {
          return Promise.resolve(
            jsonResponse([
              {
                id: 9,
                project_id: 7,
                kind: "report_docx",
                filename: malicious,
                version: 3,
                note: "Final checked report",
                created_at: "2026-07-28T12:00:00Z",
              },
            ]),
          );
        }
        if (url.endsWith("/api/projects/7/deliverables/9/download")) {
          return Promise.resolve(new Response("report"));
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithProviders(<DeliverablesPanel projectId={7} />);

    expect(await screen.findByText(malicious)).toBeVisible();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByText("Final checked report")).toBeVisible();
    expect(screen.getByText("3")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Download" }));

    expect(click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:download");
  });
});
