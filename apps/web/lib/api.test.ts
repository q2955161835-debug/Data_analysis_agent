import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  api,
  apiBlob,
  encodePathSegment,
  normalizeApiError,
  setToken,
} from "./api";
import { en, zhCN } from "./i18n/dictionaries";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("normalizeApiError", () => {
  it("maps a known domain detail to a stable localized key", () => {
    const error = normalizeApiError({ detail: "邮箱已注册" }, 409);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      messageKey: "errors.auth.emailExists",
      safeDetailZh: "邮箱已注册",
    });
  });

  it("turns Pydantic issues into field-level localization keys", () => {
    const error = normalizeApiError(
      {
        detail: [
          {
            type: "value_error",
            loc: ["body", "email"],
            msg: "value is not a valid email address",
            input: "broken",
          },
          {
            type: "missing",
            loc: ["body", "password"],
            msg: "Field required",
          },
        ],
      },
      422,
    );

    expect(error.messageKey).toBe("errors.validation.summary");
    expect(error.fieldErrors).toEqual({
      email: "errors.validation.email",
      password: "errors.validation.required",
    });
    expect(zhCN[error.messageKey as keyof typeof zhCN]).toBe(
      "请检查输入内容。",
    );
    expect(en[error.messageKey as keyof typeof en]).toBe(
      "Check the information you entered.",
    );
    expect(error.message).not.toContain("value is not");
  });

  it("logs an unknown response but exposes only a generic key", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = { detail: { stack: "C:\\private\\service.py:42" } };

    const error = normalizeApiError(raw, 500);

    expect(error.messageKey).toBe("errors.generic.server");
    expect(zhCN[error.messageKey as keyof typeof zhCN]).toBe(
      "服务器暂时无法完成请求，请稍后重试。",
    );
    expect(en[error.messageKey as keyof typeof en]).toBe(
      "The server could not complete the request. Try again.",
    );
    expect(error.message).not.toContain("private");
    expect(consoleError).toHaveBeenCalledWith(
      "Unrecognized API error response",
      raw,
    );
  });

  it("does not expose an unknown Chinese technical detail with a private path", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = { detail: "数据库连接池资源不足 C:\\private\\db.py" };

    const error = normalizeApiError(raw, 500);

    expect(error.messageKey).toBe("errors.generic.server");
    expect(error.safeDetailZh).toBeUndefined();
    expect(error.message).not.toContain("private");
  });

  it("accepts the backend business-line validation detail without logging it as unknown", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const detail =
      "业务线须为 ('survey', 'econometrics', 'scraping', 'enterprise') 之一";

    const error = normalizeApiError({ detail }, 422);

    expect(error).toMatchObject({
      status: 422,
      messageKey: "errors.validation.invalid",
      safeDetailZh: detail,
    });
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each([
    {
      status: 401,
      detail: "令牌无效或已过期",
      key: "errors.auth.sessionExpired",
      zh: "登录已过期，请重新登录。",
      en: "Your session expired. Sign in again.",
    },
    {
      status: 402,
      detail: "本月配额不足",
      key: "errors.quota.monthlyExceeded",
      zh: "本月配额不足。",
      en: "Monthly quota exceeded.",
    },
    {
      status: 403,
      detail: "需要管理员权限",
      key: "errors.auth.adminRequired",
      zh: "需要管理员权限。",
      en: "Administrator access required.",
    },
    {
      status: 409,
      detail: "邮箱已注册",
      key: "errors.auth.emailExists",
      zh: "该邮箱已注册。",
      en: "This email is already registered.",
    },
    {
      status: 413,
      detail: "文件超过 50MB 限制",
      key: "errors.files.tooLarge",
      zh: "文件超过 50MB 限制。",
      en: "The file exceeds the 50 MB limit.",
    },
    {
      status: 500,
      detail: "服务器内部错误，请稍后重试",
      key: "errors.generic.server",
      zh: "服务器暂时无法完成请求，请稍后重试。",
      en: "The server could not complete the request. Try again.",
    },
    {
      status: 503,
      detail: "服务暂时不可用，请稍后重试",
      key: "errors.generic.unavailable",
      zh: "服务暂时不可用，请稍后重试。",
      en: "The service is temporarily unavailable. Try again.",
    },
  ])(
    "normalizes status $status to a safe key with both translations",
    ({ status, detail, key, zh, en: english }) => {
      const error = normalizeApiError({ detail }, status);

      expect(error).toMatchObject({ status, messageKey: key });
      expect(zhCN[key as keyof typeof zhCN]).toBe(zh);
      expect(en[key as keyof typeof en]).toBe(english);
    },
  );

  it.each([
    {
      detail: "文件不存在",
      key: "errors.resources.fileNotFound",
      zh: "文件不存在。",
      en: "The file does not exist.",
    },
    {
      detail: "仅支持 .xlsx 与 .csv 文件",
      key: "errors.analysis.unsupportedFile",
      zh: "仅支持 .xlsx 与 .csv 文件，请转换文件后重试。",
      en: "Only .xlsx and .csv files are supported. Convert the file and try again.",
    },
    {
      detail: "无法解析数据文件",
      key: "errors.analysis.parseFile",
      zh: "无法解析数据文件，请检查文件是否损坏及编码是否受支持。",
      en: "The data file could not be parsed. Check that it is not corrupted and uses a supported encoding.",
    },
    {
      detail: "Excel 文件过大或结构过于复杂",
      key: "errors.analysis.xlsxComplex",
      zh: "Excel 文件过大或结构过于复杂，请精简工作表后重试。",
      en: "The Excel file is too large or complex. Reduce the workbook and try again.",
    },
  ])(
    "maps stable survey input detail '$detail' to actionable bilingual copy",
    ({ detail, key, zh, en: english }) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const error = normalizeApiError({ detail }, 422);

      expect(error).toMatchObject({ status: 422, messageKey: key });
      expect(zhCN[key as keyof typeof zhCN]).toBe(zh);
      expect(en[key as keyof typeof en]).toBe(english);
    },
  );

  it("extracts dynamic missing survey columns into safe bilingual details", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const detail = "以下列在数据中不存在：satisfaction, region";

    const error = normalizeApiError({ detail }, 422);

    expect(error).toMatchObject({
      status: 422,
      messageKey: "errors.analysis.missingColumns",
      safeDetailZh: detail,
      details: {
        missingColumns: ["satisfaction", "region"],
      },
    });
    expect(zhCN[error.messageKey as keyof typeof zhCN]).toBe(
      "以下列不在数据文件中，请检查列名：",
    );
    expect(en[error.messageKey as keyof typeof en]).toBe(
      "These columns are missing from the data file. Check the column names:",
    );
  });
});

describe("api", () => {
  it("sends JSON requests through the API prefix with bearer auth", async () => {
    setToken("secret-token");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 7 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      api<{ id: number }>("/projects", {
        method: "POST",
        body: JSON.stringify({ name: "study" }),
      }),
    ).resolves.toEqual({ id: 7 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(url).toBe("http://127.0.0.1:8000/api/projects");
    expect(headers.get("Authorization")).toBe("Bearer secret-token");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("clears auth and redirects non-auth 401 responses", async () => {
    const storage = window.localStorage;
    setToken("expired");
    vi.stubGlobal("window", {
      localStorage: storage,
      location: { href: "/portal" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "令牌无效或已过期" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(api("/projects")).rejects.toMatchObject({
      messageKey: "errors.auth.sessionExpired",
    });
    expect(storage.getItem("token")).toBeNull();
    expect(window.location.href).toBe("/login");
  });
});

describe("apiBlob", () => {
  it("returns binary content without trying to parse successful JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("report", {
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
    );

    const result = await apiBlob("/deliverables/4/download");

    expect(await result.text()).toBe("report");
  });

  it("uses bearer auth and applies the shared 401 redirect contract", async () => {
    const storage = window.localStorage;
    setToken("expired-blob-token");
    vi.stubGlobal("window", {
      localStorage: storage,
      location: { href: "/portal" },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "令牌无效或已过期" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiBlob("/deliverables/4/download")).rejects.toMatchObject({
      status: 401,
      messageKey: "errors.auth.sessionExpired",
    });
    const headers = new Headers(
      (fetchMock.mock.calls[0][1] as RequestInit).headers,
    );
    expect(headers.get("Authorization")).toBe("Bearer expired-blob-token");
    expect(storage.getItem("token")).toBeNull();
    expect(window.location.href).toBe("/login");
  });

  it("falls back safely for a non-JSON error response", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("upstream proxy failure", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        }),
      ),
    );

    await expect(apiBlob("/deliverables/4/download")).rejects.toMatchObject({
      status: 503,
      messageKey: "errors.generic.unavailable",
    });
    expect(consoleError).toHaveBeenCalled();
  });

  it("encodes user-controlled filename path segments", () => {
    expect(encodePathSegment("问卷 #1/最终.xlsx")).toBe(
      "%E9%97%AE%E5%8D%B7%20%231%2F%E6%9C%80%E7%BB%88.xlsx",
    );
  });
});
