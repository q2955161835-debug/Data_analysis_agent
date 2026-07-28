const BASE =
  process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000";

export type FieldErrors = Record<string, string>;
export type ApiErrorDetails = {
  missingColumns?: string[];
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public messageKey: string,
    public fieldErrors: FieldErrors = {},
    public safeDetailZh?: string,
    public details: ApiErrorDetails = {},
  ) {
    super(messageKey);
    this.name = "ApiError";
  }
}

const KNOWN_DETAILS: Record<string, string> = {
  邮箱已注册: "errors.auth.emailExists",
  邮箱或密码错误: "errors.auth.invalidCredentials",
  缺少认证信息: "errors.auth.required",
  令牌无效或已过期: "errors.auth.sessionExpired",
  用户不存在: "errors.auth.sessionExpired",
  需要管理员权限: "errors.auth.adminRequired",
  项目不存在: "errors.resources.projectNotFound",
  会话不存在: "errors.resources.conversationNotFound",
  交付物不存在: "errors.resources.deliverableNotFound",
  文件不存在: "errors.resources.fileNotFound",
  本月配额不足: "errors.quota.monthlyExceeded",
  本月沙箱配额不足: "errors.quota.sandboxExceeded",
  非法文件名: "errors.files.invalidName",
  "文件超过 50MB 限制": "errors.files.tooLarge",
  "仅支持 .xlsx 与 .csv 文件": "errors.analysis.unsupportedFile",
  无法解析数据文件: "errors.analysis.parseFile",
  "Excel 文件过大或结构过于复杂": "errors.analysis.xlsxComplex",
  "服务暂时不可用，请稍后重试": "errors.generic.unavailable",
  "服务器内部错误，请稍后重试": "errors.generic.server",
  文本包含无法处理的字符: "errors.validation.invalidCharacters",
  密码包含无法处理的字符: "errors.validation.invalidCharacters",
  "信度分析至少需要 2 个条目和 3 条有效记录":
    "errors.validation.invalid",
  "条目总分方差为 0，无法计算信度": "errors.validation.invalid",
  差异检验至少需要两个有效分组: "errors.validation.invalid",
  每个分组至少需要两条有效记录: "errors.validation.invalid",
  差异检验的残差自由度不足: "errors.validation.invalid",
};

function fallbackMessageKey(status: number): string {
  if (status === 401) return "errors.auth.required";
  if (status === 403) return "errors.auth.forbidden";
  if (status === 404) return "errors.resources.notFound";
  if (status === 422) return "errors.validation.summary";
  if (status === 503) return "errors.generic.unavailable";
  if (status >= 500) return "errors.generic.server";
  return "errors.generic.request";
}

function detailFrom(body: unknown): unknown {
  if (
    typeof body === "object" &&
    body !== null &&
    Object.prototype.hasOwnProperty.call(body, "detail")
  ) {
    return (body as { detail: unknown }).detail;
  }
  return body;
}

function isPydanticIssue(value: unknown): value is {
  type?: string;
  loc: Array<string | number>;
  msg?: string;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { loc?: unknown }).loc)
  );
}

function fieldKey(loc: Array<string | number>): string {
  const parts = loc.filter((part) => !["body", "query", "path"].includes(String(part)));
  return parts.map(String).join(".") || "form";
}

function issueMessageKey(
  issue: { type?: string; loc: Array<string | number>; msg?: string },
  field: string,
): string {
  const hint = `${issue.type ?? ""} ${issue.msg ?? ""}`.toLowerCase();
  if (hint.includes("missing") || hint.includes("required")) {
    return "errors.validation.required";
  }
  if (field.endsWith("email") || hint.includes("email")) {
    return "errors.validation.email";
  }
  if (
    field.endsWith("password") &&
    (hint.includes("short") || hint.includes("length"))
  ) {
    return "errors.validation.passwordLength";
  }
  return "errors.validation.invalid";
}

export function normalizeApiError(body: unknown, status: number): ApiError {
  const detail = detailFrom(body);
  if (typeof detail === "string" && KNOWN_DETAILS[detail]) {
    return new ApiError(status, KNOWN_DETAILS[detail], {}, detail);
  }
  if (typeof detail === "string") {
    const missingColumns = /^以下列在数据中不存在：(.+)$/u.exec(detail);
    if (missingColumns) {
      return new ApiError(
        status,
        "errors.analysis.missingColumns",
        {},
        detail,
        {
          missingColumns: missingColumns[1]
            .split(/,\s*/u)
            .map((column) => column.trim())
            .filter(Boolean),
        },
      );
    }
  }
  if (
    typeof detail === "string" &&
    /^(?:(?:mode|role|provider|业务线)\s*须为\s+.+之一|message_id 不属于该会话)$/u.test(
      detail,
    )
  ) {
    return new ApiError(
      status,
      "errors.validation.invalid",
      {},
      detail,
    );
  }
  if (Array.isArray(detail) && detail.every(isPydanticIssue)) {
    const fieldErrors = Object.fromEntries(
      detail.map((issue) => {
        const field = fieldKey(issue.loc);
        return [field, issueMessageKey(issue, field)];
      }),
    );
    return new ApiError(status, "errors.validation.summary", fieldErrors);
  }

  console.error("Unrecognized API error response", body);
  return new ApiError(status, fallbackMessageKey(status));
}

export function getToken(): string | null {
  return typeof window === "undefined"
    ? null
    : localStorage.getItem("token");
}

export function setToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem("token", token);
  else localStorage.removeItem("token");
}

function requestInit(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return { ...init, headers };
}

function handleUnauthorized(path: string, status: number): void {
  if (
    status === 401 &&
    typeof window !== "undefined" &&
    !path.startsWith("/auth/")
  ) {
    setToken(null);
    window.location.href = "/login";
  }
}

async function errorBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { nonJsonResponse: text };
  }
}

export async function api<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${BASE}/api${path}`, requestInit(init));
  handleUnauthorized(path, response.status);
  if (!response.ok) {
    throw normalizeApiError(await errorBody(response), response.status);
  }
  return response.json() as Promise<T>;
}

export async function apiBlob(
  path: string,
  init: RequestInit = {},
): Promise<Blob> {
  const response = await fetch(`${BASE}/api${path}`, requestInit(init));
  handleUnauthorized(path, response.status);
  if (!response.ok) {
    throw normalizeApiError(await errorBody(response), response.status);
  }
  return response.blob();
}

export function encodePathSegment(value: string): string {
  return encodeURIComponent(value);
}
