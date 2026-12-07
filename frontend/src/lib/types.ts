// Shapes returned by the backend admin API (see backend/README.md).

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface TenantConfig {
  id: string;
  tenantId: string;
  version: number;
  tone: string;
  instructions: string;
  /** What the business does, in plain words. Helps the assistant judge what is in scope. */
  businessDescription: string;
  language: string;
  alwaysEscalate: string[];
  /** Who at the client is emailed when a chat is handed to a human. */
  escalationEmails: string[];
  coverageThreshold: number;
  confidenceThreshold: number;
  fallbackMessage: string;
  createdAt: string;
}

export interface TenantDetail {
  tenant: Tenant;
  config: TenantConfig;
}

export type ConfigInput = Omit<TenantConfig, 'id' | 'tenantId' | 'version' | 'createdAt'>;

export type ApiKeyKind = 'publishable' | 'secret';

export interface ApiKeyCreated {
  id: string;
  name: string;
  kind: ApiKeyKind;
  prefix: string;
  /** Plaintext, returned once on creation. */
  apiKey: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  kind: ApiKeyKind;
  prefix: string;
  /** Only publishable keys are ever returned in full. */
  publishableKey: string | null;
  allowedOrigins: string[];
  rateLimitPerMin: number;
  dailyMessageCap: number;
  messagesToday: number;
  lastUsedAt: string | null;
  createdAt: string;
}

export type LauncherIcon = 'chat' | 'headset' | 'sparkle' | 'help' | 'bot' | 'message';

export interface WidgetConfig {
  title: string;
  subtitle: string;
  greeting: string;
  placeholder: string;
  primaryColor: string;
  position: 'right' | 'left';
  theme: 'light' | 'dark' | 'auto';
  suggestedQuestions: string[];
  showBranding: boolean;
  launcherLabel: string;
  launcherIcon: LauncherIcon;
  /** Uploaded logo (read-only here: changed through the upload endpoint). */
  logoUrl: string | null;
}

export interface EmbedInfo {
  baseUrl: string;
  scriptUrl: string;
}

export interface UsageDay {
  day: string;
  messages: number;
}

// ---- Knowledge base --------------------------------------------------------

export type JobStatus = 'queued' | 'processing' | 'ready' | 'unchanged' | 'failed';

export interface IngestionJob {
  id: string;
  filename: string;
  status: JobStatus;
  error: string | null;
  documentId: string | null;
  stats: {
    title?: string;
    chunks?: number;
    tokens?: number;
    tableChunks?: number;
    embeddingModel?: string;
    warnings?: string[];
    ms?: number;
    reason?: string;
    replacedExisting?: boolean;
  } | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface KbDocument {
  id: string;
  title: string;
  filename: string;
  version: number;
  status: string;
  chunks: number;
  tokens: number;
  updatedAt: string;
  /** Website pages only. */
  url?: string | null;
  kind?: string | null;
  lastCrawledAt?: string | null;
}

export interface ChunkRow {
  ordinal: number;
  headingPath: string;
  text: string;
  tokenCount: number;
  metadata: { hasTable?: boolean; hasCode?: boolean; split?: boolean };
  embeddingModel: string | null;
}

export interface PreviewResult {
  title: string;
  warnings: string[];
  chunkCount: number;
  chunks: { ordinal: number; headingPath: string; tokens: number; metadata: ChunkRow['metadata']; text: string }[];
}

export type SearchMode = 'hybrid' | 'vector' | 'keyword';

export interface Coverage {
  topSimilarity: number | null;
  threshold: number;
  covered: boolean;
}

export interface SearchResult {
  query: string;
  mode: SearchMode;
  chunks: {
    id: string;
    documentTitle: string;
    headingPath: string;
    text: string;
    similarity: number | null;
    vectorRank: number | null;
    keywordRank: number | null;
    fusedScore: number;
  }[];
  coverage: Coverage;
  embeddingModel: string;
  timings: { embedMs: number; searchMs: number; totalMs: number };
}

// ---- Chat ------------------------------------------------------------------

export type ChatAction = 'answer' | 'clarify' | 'escalate' | 'decline' | 'smalltalk' | 'rejected' | 'handoff';

export interface Citation {
  sourceId: string;
  chunkId: string;
  documentTitle: string;
  section: string;
  quote: string;
}

export interface Triage {
  category: string;
  priority: string;
  sentiment: string;
  summary: string;
}

export interface Escalation {
  reason: string;
  triage: Triage | null;
  draft: string | null;
  draftCitations: Citation[];
  details: string[];
  conversationSummary?: string;
}

export interface RetrievalLog {
  query: string;
  coverage: Coverage;
  embeddingModel: string;
  chunks: { id: string; section: string; similarity: number | null; vectorRank: number | null; keywordRank: number | null }[];
}

export type ConversationStatus = 'active' | 'escalated' | 'closed';

/** A page shown under an answer. Addresses come from the crawled site, never from the model. */
export interface PageLink {
  title: string;
  url: string;
  kind: string | null;
  /** Suggested reading only: one line on what the page is about. */
  description?: string | null;
}

export interface ChatResult {
  action: ChatAction;
  reply: string;
  citations: Citation[];
  /** Pages the answer is built from, and other pages worth reading. */
  links?: { sources: PageLink[]; suggestions: PageLink[] };
  confidence: number | null;
  escalation: Escalation | null;
  guardrails: {
    inputFlags: string[];
    intent: string | null;
    generationAttempts: number;
    outputProblems: string[];
    groundingChecked: boolean;
    /** Why each generation call stopped (end_turn, max_tokens...). */
    stopReasons?: string[];
  };
  usage: { inputTokens: number; outputTokens: number; llmCalls: number };
  timings: { totalMs: number; classifyMs?: number; rewriteMs?: number; retrieveMs?: number; generateMs?: number };
  configVersion: number;
  retrievalQuery: string | null;
  retrieval: RetrievalLog | null;
  conversationId: string | null;
  messageId: string | null;
  conversationStatus: ConversationStatus | null;
  /** Admin chat only: the model's raw structured answer before the guardrails. */
  debug?: { retrieval: RetrievalLog; generation: unknown };
}

// ---- Conversations & gaps --------------------------------------------------

export type NotifyStatus = 'pending' | 'sent' | 'failed';

export interface Handoff {
  reason: string;
  summary: string;
  at: string;
  channel?: 'email';
  notifyStatus?: NotifyStatus;
  notifiedAt?: string;
  notifyError?: string;
}

export interface Notification {
  id: string;
  kind: 'escalation' | 'contact' | 'followup';
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
}

/** What a conversation has used. `costMicros` is null for anyone who may not see money; the whole object is null for agents. */
export interface ConversationUsage {
  inputTokens: number;
  outputTokens: number;
  costMicros: number | null;
}

export interface ConversationListItem {
  id: string;
  usage: ConversationUsage | null;
  status: ConversationStatus;
  externalUserId: string | null;
  contactEmail: string | null;
  messages: number;
  summary: string;
  handoff: Handoff | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'agent';
  content: string;
  citations: Citation[] | null;
  retrieval: RetrievalLog | null;
  guardrail: { action?: string; intent?: string; escalation?: Escalation | null } | null;
  confidence: number | null;
  escalated: boolean;
  createdAt: string;
}

export interface ConversationDetail {
  conversation: { id: string; status: ConversationStatus; summary: string; externalUserId: string | null; contactEmail: string | null; contactName: string | null; handoff: Handoff | null };
  messages: StoredMessage[];
  notifications: Notification[];
  usage: ConversationUsage | null;
}

export interface Gap {
  id: string;
  query: string;
  count: number;
  status: 'open' | 'resolved' | 'ignored';
  firstSeen: string;
  lastSeen: string;
}

// ---- Accounts ---------------------------------------------------------------

export type Role = 'super_admin' | 'tenant_admin' | 'agent';

export interface AccountUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  tenantId: string | null;
  status: 'invited' | 'active' | 'disabled';
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Me {
  authenticated: boolean;
  unavailable?: boolean;
  user?: AccountUser;
  tenant?: { id: string; name: string; slug: string; status: string } | null;
}

/** Response to inviting someone: `inviteUrl` is present only when the email could not be sent. */
export interface InviteResult {
  user: AccountUser;
  emailSent: boolean;
  inviteUrl?: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AuditRow {
  id: string;
  actorEmail: string | null;
  action: string;
  target: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: string;
  tenant: { name: string; slug: string } | null;
}

// ---- Usage, cost and budgets -------------------------------------------------

export type UsageRange = '14d' | '30d' | 'month';
export type BudgetState = 'none' | 'ok' | 'warning' | 'exhausted';

/** Cost fields are micro-dollars (1,000,000 = $1), or null when the viewer may not see money. */
export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number | null;
}

export interface UsageReport {
  range: { key: UsageRange; from: string; to: string; days: number };
  /** Everything except the Playground: customer chats and document indexing. */
  customer: UsageTotals & { messages: number; conversations: number };
  playground: UsageTotals;
  daily: { day: string; messages: number; inputTokens: number; outputTokens: number; costMicros: number | null; ownInputTokens: number; ownOutputTokens: number; ownCostMicros: number }[];
  byPurpose: (UsageTotals & { purpose: string; kind: string })[];
  byModel: (UsageTotals & { model: string; name: string })[];
  /** Whose Anthropic key paid, over the period. The own-key cost is always visible (it is the tenant's own bill) and is an estimate. */
  bySource: { platform: UsageTotals; own: UsageTotals };
  budget: {
    monthlyMicros: number | null;
    spentMicros: number | null;
    alertPct: number;
    /** Share of the monthly limit used. Null when there is no limit. */
    pct: number | null;
    state: BudgetState;
    periodStart: string;
    resetsAt: string;
  };
  models: ModelInUse[];
  hasEstimates: boolean;
  showsCost: boolean;
}

export interface LlmKeyStatus {
  configured: boolean;
  /** `sk-ant-…ab12`. The key itself is never sent to the browser. */
  masked: string | null;
  status: 'valid' | 'invalid' | null;
  statusMessage: string | null;
  verifiedAt: string | null;
  lastUsedAt: string | null;
  useBackupKey: boolean;
  updatedAt: string | null;
}

export interface ModelInUse {
  role: 'answers' | 'checks' | 'search';
  label: string;
  description: string;
  id: string;
  name: string;
}

export interface SpendRow {
  tenantId: string;
  name: string;
  slug: string;
  status: string;
  spentUsd: number;
  testSpentUsd: number;
  inputTokens: number;
  outputTokens: number;
  /** Usage on the tenant's own key: not our cost. */
  ownSpentUsd: number;
  ownInputTokens: number;
  ownOutputTokens: number;
  budgetUsd: number | null;
  alertPct: number;
  pct: number | null;
  state: BudgetState;
}
