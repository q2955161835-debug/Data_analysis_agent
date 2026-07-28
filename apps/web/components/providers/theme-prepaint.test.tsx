import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ThemeProvider, useTheme } from "./theme-provider";

const preferenceScript = readFileSync(
  resolve(process.cwd(), "public/preference-init.js"),
  "utf8",
);
const themeStyles = [
  readFileSync(resolve(process.cwd(), "styles/tokens.css"), "utf8"),
  readFileSync(resolve(process.cwd(), "styles/base.css"), "utf8"),
].join("\n");

function installThemeStyles(): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = themeStyles;
  document.head.append(style);
  return style;
}

function runPreferenceScript(): void {
  Function(preferenceScript)();
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <button type="button" onClick={() => setTheme("light")}>
      {theme}
    </button>
  );
}

function activeBodyThemeTransitions(style: HTMLStyleElement): CSSStyleRule[] {
  return Array.from(style.sheet?.cssRules ?? []).filter((rule) => {
    if (!("selectorText" in rule) || !("style" in rule)) return false;
    const styleRule = rule as CSSStyleRule;
    return (
      document.body.matches(styleRule.selectorText) &&
      styleRule.style.transition.includes("background-color")
    );
  }) as CSSStyleRule[];
}

describe("theme prepaint", () => {
  it("applies a saved light theme before color transitions are enabled", () => {
    const style = installThemeStyles();
    try {
      localStorage.setItem("theme", "light");

      runPreferenceScript();

      expect(document.documentElement.dataset.theme).toBe("light");
      expect(document.documentElement.dataset.themeTransition).toBeUndefined();
      expect(activeBodyThemeTransitions(style)).toHaveLength(0);
    } finally {
      delete document.documentElement.dataset.themeTransition;
      style.remove();
    }
  });

  it("enables the 180ms color transition after ThemeProvider is ready", async () => {
    const style = installThemeStyles();
    try {
      render(
        <ThemeProvider>
          <ThemeToggle />
        </ThemeProvider>,
      );

      await waitFor(() => {
        expect(document.documentElement.dataset.themeTransition).toBe("ready");
      });
      const transitions = activeBodyThemeTransitions(style);
      expect(transitions).toHaveLength(1);
      expect(transitions[0].style.transition).toContain(
        "var(--duration-theme)",
      );
      expect(
        getComputedStyle(document.documentElement)
          .getPropertyValue("--duration-theme")
          .trim(),
      ).toBe("180ms");

      fireEvent.click(screen.getByRole("button", { name: "dark" }));
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(document.documentElement.dataset.themeTransition).toBe("ready");
      expect(activeBodyThemeTransitions(style)).toHaveLength(1);
    } finally {
      delete document.documentElement.dataset.themeTransition;
      style.remove();
    }
  });

  it("keeps a visible keyboard focus ring and disables nonessential motion when requested", () => {
    const style = installThemeStyles();
    try {
      const rules = Array.from(style.sheet?.cssRules ?? []);
      const focusRule = rules.find(
        (rule) =>
          "selectorText" in rule &&
          (rule as CSSStyleRule).selectorText === ":focus-visible",
      ) as CSSStyleRule | undefined;
      expect(focusRule?.style.outline).toContain("2px solid");
      expect(focusRule?.style.boxShadow).toContain("var(--shadow-focus)");

      const reducedMotion = rules.find(
        (rule) =>
          "conditionText" in rule &&
          String((rule as CSSMediaRule).conditionText).includes(
            "prefers-reduced-motion",
          ),
      ) as CSSMediaRule | undefined;
      const reducedRule = Array.from(reducedMotion?.cssRules ?? []).find(
        (rule) =>
          "style" in rule &&
          (rule as CSSStyleRule).style.transitionDuration === "0.01ms",
      ) as CSSStyleRule | undefined;
      expect(reducedRule?.style.animationDuration).toBe("0.01ms");
      expect(reducedRule?.style.animationIterationCount).toBe("1");
    } finally {
      style.remove();
    }
  });
});
