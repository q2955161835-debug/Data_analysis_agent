import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/components/providers/i18n-provider";

import Home from "./page";

const router = vi.hoisted(() => ({
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

afterEach(() => {
  router.replace.mockReset();
});

describe("root redirect", () => {
  it("sends an authenticated user to the portal", async () => {
    localStorage.setItem("token", "active");
    render(
      <I18nProvider>
        <Home />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith("/portal");
    });
  });

  it("sends a signed-out user to login", async () => {
    render(
      <I18nProvider>
        <Home />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith("/login");
    });
  });
});
