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
