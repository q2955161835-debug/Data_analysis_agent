import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.dataset.theme = "";
  document.documentElement.dataset.language = "";
  document.documentElement.lang = "zh-CN";
});
