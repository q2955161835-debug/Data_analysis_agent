"use client";

import { useI18n } from "@/components/providers/i18n-provider";
import { useTheme } from "@/components/providers/theme-provider";
import { Select } from "@/components/ui";

export function SettingsControls() {
  const { language, setLanguage, t } = useI18n();
  const { theme, setTheme } = useTheme();

  return (
    <div className="settings-controls" aria-label={t("settings.display")}>
      <Select
        compact
        label={t("settings.language")}
        value={language}
        onChange={(event) =>
          setLanguage(event.target.value === "zh-CN" ? "zh-CN" : "en")
        }
        options={[
          { value: "zh-CN", label: t("settings.chinese") },
          { value: "en", label: t("settings.english") },
        ]}
      />
      <Select
        compact
        label={t("settings.theme")}
        value={theme}
        onChange={(event) =>
          setTheme(event.target.value === "light" ? "light" : "dark")
        }
        options={[
          { value: "dark", label: t("settings.dark") },
          { value: "light", label: t("settings.light") },
        ]}
      />
    </div>
  );
}
