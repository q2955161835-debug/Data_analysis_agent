export type UserAccount = {
  id: number;
  email: string;
  display_name: string;
  plan_code: string;
};

export type UsageSummary = {
  plan_code: string;
  llm_tokens_used: number;
  llm_tokens_budget: number;
  sandbox_seconds_used: number;
  sandbox_seconds_budget: number;
};

export type BusinessLine =
  | "survey"
  | "econometrics"
  | "scraping"
  | "enterprise";

export type Project = {
  id: number;
  name: string;
  business_line: BusinessLine;
  status: string;
};

export type ConversationMode = "service" | "pro";

export type Conversation = {
  id: number;
  project_id: number;
  mode: ConversationMode;
  state: string;
  title: string;
  needs_human: boolean;
  parent_conversation_id: number | null;
  fork_message_id: number | null;
};

export type Message = {
  id: number;
  role: string;
  content: string;
  meta: string;
  created_at: string;
};

export type ChatResponse = {
  user_message: Message;
  assistant_message: Message;
  conversation: Conversation;
};

export type ProjectFile = {
  filename: string;
  size: number;
};

export type Execution = {
  id: number;
  code: string;
  stdout: string;
  stderr: string;
  images: string[];
  status: string;
  duration_ms: number;
  created_at: string;
};

export type Deliverable = {
  id: number;
  project_id: number;
  kind: string;
  filename: string;
  version: number;
  note: string;
  created_at: string;
};

export type SurveySummary = {
  profile?: {
    n_rows?: number | null;
    n_cols?: number | null;
    columns?: Array<{
      name?: string | null;
      dtype?: string | null;
      missing?: number | null;
    }> | null;
  } | null;
  alpha?: number | null;
  descriptives?: Array<Record<string, string | number | null>> | null;
  group_tests?: Array<Record<string, unknown>> | null;
  correlations?: Array<{
    x?: string | null;
    y?: string | null;
    r?: number | null;
    p?: number | null;
  }> | null;
  regression?: {
    n?: number | null;
    r2?: number | null;
    adj_r2?: number | null;
    f_p?: number | null;
    coefs?: Array<{
      name?: string | null;
      coef?: number | null;
      se?: number | null;
      t?: number | null;
      p?: number | null;
      vif?: number | null;
    }> | null;
  } | null;
};

export type SurveyAnalysisResponse = {
  summary?: SurveySummary | null;
  warnings?: string[] | null;
  deliverable: Deliverable;
};

export type AdminEscalation = {
  id: number;
  project_id: number;
  project_name: string;
  user_id: number;
  mode: string;
  state: string;
  title: string;
  created_at: string;
};

export type AuditLog = {
  id: number;
  user_id: number | null;
  action: string;
  detail: unknown;
  created_at: string;
};

export type AdminUser = UserAccount & {
  created_at: string;
};
