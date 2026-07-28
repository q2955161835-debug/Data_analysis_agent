import { act, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/tests/render-with-providers";

import { StudioDashboard } from "./studio-dashboard";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const user = {
  id: 1,
  email: "admin@example.com",
  display_name: "Admin",
  plan_code: "pro",
};
const usage = {
  plan_code: "pro",
  llm_tokens_used: 10,
  llm_tokens_budget: 100,
  sandbox_seconds_used: 5,
  sandbox_seconds_budget: 20,
};

beforeEach(() => {
  localStorage.setItem("language", "en");
});

describe("StudioDashboard", () => {
  it("shows a whole-page bilingual permission state when an admin endpoint returns 403", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) return Promise.resolve(jsonResponse(usage));
        if (url.endsWith("/api/me")) return Promise.resolve(jsonResponse(user));
        if (url.includes("/api/admin/")) {
          return Promise.resolve(jsonResponse({ detail: "需要管理员权限" }, 403));
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    renderWithProviders(<StudioDashboard />);

    expect(
      await screen.findByRole("heading", {
        name: "Administrator access required",
      }),
    ).toBeVisible();
    expect(screen.getByText(/current account is not allowed/i)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("loads the three real admin tables and renders audit detail as inert text", async () => {
    const malicious = '<img src=x onerror="window.pwned=true">';
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) return Promise.resolve(jsonResponse(usage));
        if (url.endsWith("/api/me")) return Promise.resolve(jsonResponse(user));
        if (url.endsWith("/api/admin/escalations")) {
          return Promise.resolve(
            jsonResponse([
              {
                id: 11,
                project_id: 7,
                project_name: "Customer pulse",
                user_id: 4,
                mode: "service",
                state: "waiting",
                title: "Needs review",
                created_at: "2026-07-28T12:00:00Z",
              },
            ]),
          );
        }
        if (url.endsWith("/api/admin/audit?limit=100")) {
          return Promise.resolve(
            jsonResponse([
              {
                id: 3,
                user_id: 4,
                action: "analysis.survey",
                detail: { untrusted: malicious },
                created_at: "2026-07-28T12:01:00Z",
              },
            ]),
          );
        }
        if (url.endsWith("/api/admin/users")) {
          return Promise.resolve(
            jsonResponse([
              {
                id: 4,
                email: "analyst@example.com",
                display_name: "Analyst",
                plan_code: "free",
                created_at: "2026-07-28T09:00:00Z",
              },
            ]),
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    renderWithProviders(<StudioDashboard />);

    const escalation = await screen.findByRole("table", {
      name: "Escalation queue",
    });
    expect(within(escalation).getByText("Customer pulse")).toBeVisible();
    const audit = screen.getByRole("table", {
      name: "Most recent 100 audit logs",
    });
    expect(
      within(audit).getByText(JSON.stringify({ untrusted: malicious })),
    ).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
    expect(
      within(screen.getByRole("table", { name: "Users" })).getByText(
        "analyst@example.com",
      ),
    ).toBeVisible();
  });

  it("distinguishes loading from a non-permission error", async () => {
    let resolveAudit!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) return Promise.resolve(jsonResponse(usage));
        if (url.endsWith("/api/me")) return Promise.resolve(jsonResponse(user));
        if (url.endsWith("/api/admin/escalations")) return Promise.resolve(jsonResponse([]));
        if (url.endsWith("/api/admin/users")) return Promise.resolve(jsonResponse([]));
        if (url.endsWith("/api/admin/audit?limit=100")) {
          return new Promise<Response>((resolve) => {
            resolveAudit = resolve;
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    renderWithProviders(<StudioDashboard />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Loading the operations studio",
    );

    resolveAudit(jsonResponse({ detail: "服务器内部错误，请稍后重试" }, 500));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server could not complete the request",
    );
  });

  it("prioritizes a later admin 403 over an earlier ordinary request failure", async () => {
    let resolveUsers!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/me/usage")) {
          return Promise.resolve(jsonResponse(usage));
        }
        if (url.endsWith("/api/me")) return Promise.resolve(jsonResponse(user));
        if (url.endsWith("/api/admin/escalations")) {
          return Promise.resolve(jsonResponse([]));
        }
        if (url.endsWith("/api/admin/audit?limit=100")) {
          return Promise.resolve(
            jsonResponse({ detail: "服务器内部错误，请稍后重试" }, 500),
          );
        }
        if (url.endsWith("/api/admin/users")) {
          return new Promise<Response>((resolve) => {
            resolveUsers = resolve;
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );
    renderWithProviders(<StudioDashboard />);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Loading the operations studio",
    );
    await act(async () => {
      resolveUsers(jsonResponse({ detail: "需要管理员权限" }, 403));
    });

    expect(
      await screen.findByRole("heading", {
        name: "Administrator access required",
      }),
    ).toBeVisible();
    expect(screen.queryByText(/server could not complete/i)).toBeNull();
  });
});
