import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  api,
  apiBlob,
  encodePathSegment,
  normalizeApiError,
  setToken,
} from "./api";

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
    expect(error.message).not.toContain("value is not");
  });

  it("logs an unknown response but exposes only a generic key", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = { detail: { stack: "C:\\private\\service.py:42" } };

    const error = normalizeApiError(raw, 500);

    expect(error.messageKey).toBe("errors.generic.server");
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
