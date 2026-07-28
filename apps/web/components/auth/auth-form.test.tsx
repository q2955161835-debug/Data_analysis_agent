import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/components/providers/i18n-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";

import { AuthForm } from "./auth-form";

const router = vi.hoisted(() => ({
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

const tokenResponse = {
  access_token: "new-token",
  token_type: "bearer",
  user: {
    id: 14,
    email: "analyst@example.com",
    display_name: "Analyst",
    plan_code: "beta-free",
  },
};

function renderAuth(mode: "login" | "register") {
  localStorage.setItem("language", "zh-CN");
  return render(
    <ThemeProvider>
      <I18nProvider>
        <AuthForm mode={mode} />
      </I18nProvider>
    </ThemeProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  router.replace.mockReset();
});

describe("AuthForm", () => {
  it("logs in, stores the token, and enters the portal", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(tokenResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderAuth("login");

    await user.type(screen.getByLabelText("邮箱"), "analyst@example.com");
    await user.type(screen.getByLabelText("密码"), "password123");
    await user.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(localStorage.getItem("token")).toBe("new-token");
      expect(router.replace).toHaveBeenCalledWith("/portal");
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8000/api/auth/login");
    expect(JSON.parse(String(init.body))).toEqual({
      email: "analyst@example.com",
      password: "password123",
    });
  });

  it("registers with the backend display_name contract", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(tokenResponse), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderAuth("register");

    await user.type(screen.getByLabelText("显示名称"), "Analyst");
    await user.type(screen.getByLabelText("邮箱"), "analyst@example.com");
    await user.type(screen.getByLabelText("密码"), "password123");
    await user.click(screen.getByRole("button", { name: "注册" }));

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith("/portal");
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      display_name: "Analyst",
      email: "analyst@example.com",
      password: "password123",
    });
  });

  it("shows a localized safe error and never the raw response", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "邮箱或密码错误" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    renderAuth("login");

    await user.type(screen.getByLabelText("邮箱"), "analyst@example.com");
    await user.type(screen.getByLabelText("密码"), "wrong");
    await user.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "邮箱或密码错误。",
    );
    expect(screen.queryByText('{"detail":"邮箱或密码错误"}')).not.toBeInTheDocument();
  });

  it("keeps the entered credentials while theme and language change", async () => {
    const user = userEvent.setup();
    renderAuth("login");
    const email = screen.getByLabelText("邮箱");

    expect(screen.getByLabelText("显示设置")).toBeVisible();
    await user.type(email, "draft@example.com");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "主题" }),
      "light",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "语言" }),
      "en",
    );

    expect(email).toHaveValue("draft@example.com");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
  });
});
