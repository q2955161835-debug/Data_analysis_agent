"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { safeStorageGet, safeStorageSet } from "@/lib/safe-storage";

export type Theme = "dark" | "light";

type ThemeContextValue = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function preferredTheme(): Theme {
  const saved = safeStorageGet("theme");
  if (saved === "dark" || saved === "light") return saved;
  const prepared = document.documentElement.dataset.theme;
  return prepared === "light" ? "light" : "dark";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>("dark");
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    const prepared = preferredTheme();
    applyTheme(prepared);
    setTheme(prepared);
    setInitialized(true);
  }, []);

  useEffect(() => {
    if (!initialized) return;
    applyTheme(theme);
  }, [initialized, theme]);

  useEffect(() => {
    if (!initialized) return;
    document.documentElement.dataset.themeTransition = "ready";
    return () => {
      delete document.documentElement.dataset.themeTransition;
    };
  }, [initialized]);

  const value = useMemo(() => ({ theme, setTheme }), [theme]);

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  safeStorageSet("theme", theme);
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return value;
}
