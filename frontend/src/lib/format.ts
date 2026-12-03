export function timeAgo(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  const s = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const fmtNum = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString());
/** Compact token counts: 1,234 stays as is; 12,400 becomes 12.4K; 3,100,000 becomes 3.10M. */
export function fmtTokens(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 10_000) return n.toLocaleString();
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(n < 100_000_000 ? 2 : 1)}M`;
}

/** Micro-dollars as money. Amounts under a dollar keep four decimals so a few cents of usage never reads as $0.00. */
export function fmtMicros(micros: number | null | undefined): string {
  if (micros == null) return '—';
  const usd = micros / 1_000_000;
  if (usd === 0) return '$0.00';
  return `$${usd.toLocaleString('en-US', usd < 1 ? { minimumFractionDigits: 4, maximumFractionDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
export const fmtUsd = (usd: number | null | undefined) => (usd == null ? '—' : fmtMicros(Math.round(usd * 1_000_000)));
export const fmtPct = (p: number | null | undefined) => (p == null ? '—' : `${p < 10 ? p.toFixed(1) : Math.round(p)}%`);

export const fmtSim = (n: number | null | undefined) => (n == null ? '—' : n.toFixed(3));
export const fmtMs = (n: number | null | undefined) => (n == null ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/** Plain-language labels for the backend's machine-readable escalation reasons. */
export const ESCALATION_REASONS: Record<string, string> = {
  sensitive_topic: 'Sensitive topic',
  customer_requested_human: 'Customer asked for a person',
  no_kb_coverage: 'Not covered by the knowledge base',
  kb_does_not_answer: 'Knowledge base does not answer this',
  failed_grounding: 'Draft failed the grounding checks',
  low_confidence: 'Low confidence',
  model_requested_human: 'Needs a person to act',
  model_refusal: 'Model declined to answer',
  llm_unavailable: 'AI service unavailable',
  retrieval_unavailable: 'Search unavailable',
  budget_exhausted: 'Monthly AI budget reached',
};
export const reasonLabel = (r: string) => ESCALATION_REASONS[r] ?? r;
