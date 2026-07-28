import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Execution } from "@/lib/contracts";
import { renderWithProviders } from "@/tests/render-with-providers";

import { ExecutionImages, ExecutionPanel } from "./ExecutionPanel";
import { DataPulse } from "./workspace/data-pulse";

const malicious = '<img src=x onerror="window.pwned=true">';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ExecutionWithPulse({
  onLoaded,
}: {
  onLoaded: (sourceProjectId: number, rows: Execution[]) => void;
}) {
  const [executions, setExecutions] = useState<Execution[]>([]);
  const handleLoaded = useCallback(
    (sourceProjectId: number, rows: Execution[]) => {
      onLoaded(sourceProjectId, rows);
      setExecutions(rows);
    },
    [onLoaded],
  );
  return (
    <>
      <ExecutionPanel projectId={7} onLoaded={handleLoaded} />
      <DataPulse messages={[]} executions={executions} />
    </>
  );
}

beforeEach(() => {
  localStorage.setItem("language", "en");
  vi.stubGlobal("fetch", vi.fn());
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn((blob: Blob) => `blob:${blob.size}`),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});

describe("ExecutionPanel", () => {
  it("loads real executions, renders untrusted stderr as text, and posts code with timeout", async () => {
    const initial = {
      id: 1,
      code: "print('old')",
      stdout: "old",
      stderr: malicious,
      images: [],
      status: "error",
      duration_ms: 420,
      created_at: "2026-07-28T10:00:00Z",
    };
    const created = {
      id: 2,
      code: "print('new')",
      stdout: "new",
      stderr: "",
      images: [],
      status: "ok",
      duration_ms: 120,
      created_at: "2026-07-28T11:00:00Z",
    };
    const fetchMock = vi.mocked(fetch).mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/projects/7/executions") && init?.method === "POST") {
          return Promise.resolve(jsonResponse(created, 201));
        }
        if (url.endsWith("/api/projects/7/executions")) {
          return Promise.resolve(jsonResponse([initial]));
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    const user = userEvent.setup();

    renderWithProviders(<ExecutionPanel projectId={7} />);

    expect(await screen.findByText(malicious)).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: /420 ms/ })).toBeVisible();

    await user.clear(screen.getByRole("textbox", { name: "Python code" }));
    await user.type(
      screen.getByRole("textbox", { name: "Python code" }),
      "print('new')",
    );
    await user.clear(screen.getByRole("spinbutton", { name: "Timeout (seconds)" }));
    await user.type(
      screen.getByRole("spinbutton", { name: "Timeout (seconds)" }),
      "12",
    );
    await user.click(screen.getByRole("button", { name: "Run code" }));

    expect(await screen.findByText("new")).toBeVisible();
    const post = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).endsWith("/api/projects/7/executions") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      code: "print('new')",
      timeout: 12,
    });
  });

  it("keeps a fast POST result when the initial GET succeeds later", async () => {
    let resolveGet!: (response: Response) => void;
    let resolvePost!: (response: Response) => void;
    const onLoaded = vi.fn();
    const created = {
      id: 2,
      code: "fast POST result",
      stdout: "created",
      stderr: "",
      images: [],
      status: "ok",
      duration_ms: 20,
      created_at: "2026-07-29T01:00:00Z",
    };
    const initial = {
      ...created,
      id: 1,
      code: "slow GET history",
      stdout: "history",
      duration_ms: 10,
      created_at: "2026-07-29T00:00:00Z",
    };
    vi.mocked(fetch).mockImplementation(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          if (init?.method === "POST") resolvePost = resolve;
          else resolveGet = resolve;
        }),
    );
    const user = userEvent.setup();

    renderWithProviders(<ExecutionWithPulse onLoaded={onLoaded} />);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Run code" }));
    await act(async () => {
      resolvePost(jsonResponse(created, 201));
    });

    expect(
      await screen.findByText("fast POST result", { selector: "code" }),
    ).toBeVisible();
    expect(onLoaded).toHaveBeenLastCalledWith(7, [created]);
    const pulse = screen.getByRole("region", { name: "Data Pulse" });
    expect(within(pulse).getByText(/ok · 20 ms/)).toBeVisible();

    await act(async () => {
      resolveGet(jsonResponse([initial]));
    });

    expect(
      screen.getByText("fast POST result", { selector: "code" }),
    ).toBeVisible();
    expect(
      screen.getByText("slow GET history", { selector: "code" }),
    ).toBeVisible();
    expect(within(pulse).getByText(/ok · 20 ms/)).toBeVisible();
    expect(onLoaded).toHaveBeenLastCalledWith(
      7,
      expect.arrayContaining([created]),
    );
  });

  it("ignores an initial GET error that arrives after a successful POST", async () => {
    let resolveGet!: (response: Response) => void;
    let resolvePost!: (response: Response) => void;
    const onLoaded = vi.fn();
    const created = {
      id: 3,
      code: "survives late GET error",
      stdout: "created",
      stderr: "",
      images: [],
      status: "ok",
      duration_ms: 30,
      created_at: "2026-07-29T01:01:00Z",
    };
    vi.mocked(fetch).mockImplementation(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          if (init?.method === "POST") resolvePost = resolve;
          else resolveGet = resolve;
        }),
    );
    const user = userEvent.setup();

    renderWithProviders(<ExecutionWithPulse onLoaded={onLoaded} />);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Run code" }));
    await act(async () => {
      resolvePost(jsonResponse(created, 201));
    });
    expect(
      await screen.findByText("survives late GET error", {
        selector: "code",
      }),
    ).toBeVisible();

    await act(async () => {
      resolveGet(jsonResponse({ detail: "服务暂时不可用，请稍后重试" }, 503));
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText("survives late GET error", { selector: "code" }),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "Data Pulse" })).getByText(
        /ok · 30 ms/,
      ),
    ).toBeVisible();
    expect(onLoaded).toHaveBeenLastCalledWith(7, [created]);
  });

  it("revokes every execution image URL when images are replaced or unmounted", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(
        new Response("image", { headers: { "Content-Type": "image/png" } }),
      ),
    );
    const { rerender, unmount } = renderWithProviders(
      <ExecutionImages projectId={7} images={["first image.png"]} />,
    );
    expect(await screen.findByRole("img", { name: "first image.png" })).toHaveAttribute(
      "src",
      "blob:5",
    );

    rerender(
      <ExecutionImages projectId={7} images={["second.png"]} />,
    );
    await waitFor(() => {
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:5");
    });
    expect(await screen.findByRole("img", { name: "second.png" })).toBeVisible();

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContain(
      "http://127.0.0.1:8000/api/projects/7/outputs/first%20image.png",
    );
  });

  it("revokes a blob URL even when its request resolves after unmount", async () => {
    let resolveImage!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveImage = resolve;
        }),
    );
    const { unmount } = renderWithProviders(
      <ExecutionImages projectId={7} images={["late.png"]} />,
    );
    unmount();
    resolveImage(new Response("image"));

    await waitFor(() => {
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:5");
    });
  });

  it("keeps successful images when a sibling request fails and later revokes the URL", async () => {
    let resolveSlow!: (response: Response) => void;
    let resolveFailure!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      return new Promise<Response>((resolve) => {
        if (url.endsWith("/slow.png")) resolveSlow = resolve;
        else resolveFailure = resolve;
      });
    });
    const { unmount } = renderWithProviders(
      <ExecutionImages
        projectId={7}
        images={["slow.png", "missing.png"]}
      />,
    );
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveFailure(
        new Response(JSON.stringify({ detail: "文件不存在" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      );
      await Promise.resolve();
    });
    await act(async () => {
      resolveSlow(new Response("success"));
    });

    expect(
      await screen.findByRole("img", { name: "slow.png" }),
    ).toHaveAttribute("src", "blob:7");
    expect(screen.queryByRole("img", { name: "missing.png" })).toBeNull();
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:7");

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:7");
  });
});
