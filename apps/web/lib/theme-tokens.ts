export type ThemeName = "dark" | "light";

const chartFallbacks = {
  dark: { text: "#a9bac8", accent: "#35d4c8" },
  light: { text: "#435768", accent: "#0c9f98" },
} satisfies Record<ThemeName, { text: string; accent: string }>;

export function chartThemeColors(
  theme: ThemeName,
  root: HTMLElement = document.documentElement,
) {
  const styles = getComputedStyle(root);
  return {
    text:
      styles.getPropertyValue("--chart-text").trim() ||
      chartFallbacks[theme].text,
    accent:
      styles.getPropertyValue("--chart-accent").trim() ||
      chartFallbacks[theme].accent,
  };
}
