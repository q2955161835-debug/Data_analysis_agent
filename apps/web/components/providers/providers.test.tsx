import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ThemeProvider,
  useTheme,
} from "./theme-provider";
import {
  I18nProvider,
  useI18n,
} from "./i18n-provider";

afterEach(() => {
  vi.unstubAllGlobals();
});

function ThemeHarness() {
  const { theme, setTheme } = useTheme();
  const [draft, setDraft] = useState("");
  return (
    <>
      <output aria-label="theme">{theme}</output>
      <input
        aria-label="draft"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="button" onClick={() => setTheme("light")}>
        light
      </button>
    </>
  );
}

function LanguageHarness() {
  const { language, setLanguage, t, formatFileSize } = useI18n();
  const [draft, setDraft] = useState("");
  return (
    <>
      <output aria-label="language">{language}</output>
      <output aria-label="sign-in">{t("auth.login.submit")}</output>
      <output aria-label="file-size">{formatFileSize(1536)}</output>
      <input
        aria-label="localized draft"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="button" onClick={() => setLanguage("zh-CN")}>
        中文
      </button>
    </>
  );
}

describe("ThemeProvider", () => {
  it("uses dark on first visit and persists an explicit switch", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: true,
        media: "(prefers-color-scheme: light)",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );
    render(
      <ThemeProvider>
        <ThemeHarness />
      </ThemeProvider>,
    );

    expect(screen.getByLabelText("theme")).toHaveTextContent("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    fireEvent.click(screen.getByRole("button", { name: "light" }));

    expect(screen.getByLabelText("theme")).toHaveTextContent("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("theme")).toBe("light");
  });

  it("switches theme without remounting or clearing a form draft", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <ThemeHarness />
      </ThemeProvider>,
    );

    await user.type(screen.getByLabelText("draft"), "unfinished");
    await user.click(screen.getByRole("button", { name: "light" }));

    expect(screen.getByLabelText("draft")).toHaveValue("unfinished");
  });

  it("initializes with the safe dark fallback when storage access throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    render(
      <ThemeProvider>
        <ThemeHarness />
      </ThemeProvider>,
    );

    expect(await screen.findByLabelText("theme")).toHaveTextContent("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});

describe("I18nProvider", () => {
  it("hydrates without mismatching an English browser against the server default", async () => {
    const browserWindow = window;
    vi.stubGlobal("window", undefined);
    const serverHtml = renderToString(
      <I18nProvider>
        <LanguageHarness />
      </I18nProvider>,
    );
    vi.stubGlobal("window", browserWindow);
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = serverHtml;
    document.body.append(container);

    expect(container.textContent).toBe("");

    let root: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(
        container,
        <I18nProvider>
          <LanguageHarness />
        </I18nProvider>,
      );
    });

    const messages = consoleError.mock.calls.flat().join(" ");
    expect(messages).not.toContain("hydrated but");
    expect(container).toHaveTextContent("Sign in");
    await act(async () => root!.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("uses the browser language only for the first choice", async () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");

    render(
      <I18nProvider>
        <LanguageHarness />
      </I18nProvider>,
    );

    expect(screen.getByLabelText("language")).toHaveTextContent("en");
    expect(screen.getByLabelText("sign-in")).toHaveTextContent("Sign in");
    await waitFor(() => {
      expect(document.documentElement.lang).toBe("en");
      expect(localStorage.getItem("language")).toBe("en");
    });
  });

  it("switches language in place and formats file sizes with Intl", async () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <LanguageHarness />
      </I18nProvider>,
    );

    await user.type(screen.getByLabelText("localized draft"), "survey");
    expect(screen.getByLabelText("file-size")).toHaveTextContent("1.5 KB");
    await user.click(screen.getByRole("button", { name: "中文" }));

    expect(screen.getByLabelText("localized draft")).toHaveValue("survey");
    expect(screen.getByLabelText("sign-in")).toHaveTextContent("登录");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(localStorage.getItem("language")).toBe("zh-CN");
  });

  it("initializes from the browser language when storage access throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");

    render(
      <I18nProvider>
        <LanguageHarness />
      </I18nProvider>,
    );

    expect(await screen.findByLabelText("language")).toHaveTextContent("en");
    expect(screen.getByLabelText("sign-in")).toHaveTextContent("Sign in");
    expect(document.documentElement.lang).toBe("en");
  });
});
