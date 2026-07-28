"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { en, zhCN, type MessageKey } from "@/lib/i18n/dictionaries";
import { safeStorageGet, safeStorageSet } from "@/lib/safe-storage";

export type Language = "zh-CN" | "en";

type I18nContextValue = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: MessageKey | string) => string;
  formatDate: (value: Date | number | string) => string;
  formatNumber: (value: number) => string;
  formatPercent: (value: number) => string;
  formatFileSize: (bytes: number) => string;
};

const I18nContext = createContext<I18nContextValue | null>(null);

function preferredLanguage(): Language {
  const saved = safeStorageGet("language");
  if (saved === "zh-CN" || saved === "en") return saved;
  const prepared = document.documentElement.dataset.language;
  if (prepared === "zh-CN" || prepared === "en") return prepared;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>("zh-CN");
  const [initialized, setInitialized] = useState(false);
  const locale = language === "en" ? "en-US" : "zh-CN";
  const dictionary = language === "en" ? en : zhCN;

  useEffect(() => {
    const prepared = preferredLanguage();
    applyLanguage(prepared);
    setLanguage(prepared);
    setInitialized(true);
  }, []);

  useEffect(() => {
    if (!initialized) return;
    applyLanguage(language);
  }, [initialized, language]);

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      setLanguage,
      t: (key) =>
        dictionary[key as MessageKey] ?? dictionary["errors.generic.request"],
      formatDate: (input) =>
        new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(input)),
      formatNumber: (input) => new Intl.NumberFormat(locale).format(input),
      formatPercent: (input) =>
        new Intl.NumberFormat(locale, {
          style: "percent",
          maximumFractionDigits: 1,
        }).format(input),
      formatFileSize: (bytes) => formatFileSize(bytes, locale),
    }),
    [dictionary, language, locale],
  );

  return (
    <I18nContext.Provider value={value}>
      {initialized ? (
        children
      ) : (
        <div className="preference-boot" aria-hidden="true" />
      )}
    </I18nContext.Provider>
  );
}

function applyLanguage(language: Language): void {
  document.documentElement.lang = language;
  document.documentElement.dataset.language = language;
  safeStorageSet("language", language);
}

function formatFileSize(bytes: number, locale: string): string {
  const safeBytes = Math.max(0, bytes);
  const units = ["B", "KB", "MB", "GB", "TB"];
  if (safeBytes < 1024) {
    return `${new Intl.NumberFormat(locale).format(safeBytes)} B`;
  }
  const unitIndex = Math.min(
    Math.floor(Math.log(safeBytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = safeBytes / 1024 ** unitIndex;
  return `${new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  }).format(value)} ${units[unitIndex]}`;
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (!value) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return value;
}
