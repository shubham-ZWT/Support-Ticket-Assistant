'use client';

import { ChevronRight } from 'lucide-react';
import { fmtMs, fmtNum, fmtSim, reasonLabel } from '@/lib/format';
import type { ChatAction, ChatResult } from '@/lib/types';
import { Badge, Meter, Notice, cn, type Tone } from '../ui';

export const ACTION_META: Record<ChatAction, { label: string; tone: Tone }> = {
  answer: { label: 'Answered', tone: 'ok' },
  clarify: { label: 'Asked a follow-up', tone: 'accent' },
  escalate: { label: 'Escalated to a human', tone: 'warn' },
  decline: { label: 'Declined', tone: 'neutral' },
  smalltalk: { label: 'Small talk', tone: 'neutral' },
  rejected: { label: 'Rejected input', tone: 'neutral' },
  handoff: { label: 'With a human', tone: 'warn' },
};

function Section({ title, defaultOpen = true, children, right }: { title: string; defaultOpen?: boolean; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <details open={defaultOpen} className="group border-b border-border last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 hover:bg-surface-2/50">
        <ChevronRight className="size-3.5 text-muted transition-transform group-open:rotate-90" aria-hidden />
        <span className="flex-1 text-[14px] font-semibold tracking-[-0.006em] text-fg">{title}</span>
        {right}
      </summary>
      <div className="px-4 pt-1 pb-4">{children}</div>
    </details>
  );
}

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 py-1 text-xs">
    <dt className="shrink-0 text-muted">{k}</dt>
    <dd className="min-w-0 text-right">{children}</dd>
  </div>
);

const PRIORITY_TONE: Record<string, Tone> = { urgent: 'danger', high: 'warn', normal: 'neutral', low: 'neutral' };
const SENTIMENT_TONE: Record<string, Tone> = { negative: 'danger', neutral: 'neutral', positive: 'ok' };

export function Inspector({ result, userMessage }: { result: ChatResult | null; userMessage?: string }) {
  if (!result) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 text-center">
        <p className="text-sm font-medium">Inspector</p>
        <p className="mt-1 max-w-56 text-xs text-muted">Send a message, then select any reply to see exactly how it was produced: guardrails, retrieval, escalation and cost.</p>
      </div>
    );
  }

  const meta = ACTION_META[result.action];
  const esc = result.escalation;
  const retrieval = result.retrieval ?? result.debug?.retrieval ?? null;
  const rewritten = retrieval && userMessage && retrieval.query !== userMessage;
  const g = result.guardrails;
  const outage = esc?.reason === 'llm_unavailable';

  return (
    <div className="fade-in">
      <Section title="Outcome" right={<Badge tone={meta.tone}>{meta.label}</Badge>}>
        {outage ? (
          <Notice tone="warn" className="mb-3">
            The AI service could not be reached, so this was handed to a human. Check that <code className="font-mono">ANTHROPIC_API_KEY</code> is set in <code className="font-mono">backend/.env</code> and restart the backend.
          </Notice>
        ) : null}
        <dl>
          {esc ? <Row k="Reason">{reasonLabel(esc.reason)}</Row> : null}
          {g.intent ? <Row k="Detected intent"><span className="font-mono">{g.intent}</span></Row> : null}
          {result.confidence != null ? (
            <Row k="Model confidence">
              <span className="font-mono">{result.confidence.toFixed(2)}</span>
            </Row>
          ) : null}
        </dl>
        {result.confidence != null ? <div className="mt-1.5"><Meter value={result.confidence} tone={result.confidence >= 0.7 ? 'ok' : 'warn'} /></div> : null}
      </Section>

      {esc ? (
        <Section title="Hand-off for the agent">
          {esc.triage ? (
            <div className="mb-3 space-y-2 rounded-md border border-border bg-surface-2/50 p-3">
              <div className="flex flex-wrap gap-1.5">
                <Badge>{esc.triage.category}</Badge>
                <Badge tone={PRIORITY_TONE[esc.triage.priority] ?? 'neutral'}>priority: {esc.triage.priority}</Badge>
                <Badge tone={SENTIMENT_TONE[esc.triage.sentiment] ?? 'neutral'}>{esc.triage.sentiment}</Badge>
              </div>
              <p className="text-xs leading-relaxed">{esc.triage.summary}</p>
            </div>
          ) : null}
          {esc.conversationSummary ? (
            <div className="mb-3">
              <p className="mb-1 text-xs font-medium">Conversation summary</p>
              <p className="text-xs leading-relaxed text-muted">{esc.conversationSummary}</p>
            </div>
          ) : null}
          {esc.details.length > 0 ? (
            <ul className="mb-3 list-disc space-y-0.5 pl-4 text-xs text-muted">
              {esc.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : null}
          {esc.draft ? (
            <div>
              <p className="mb-1 text-xs font-medium">Held-back draft <span className="font-normal text-muted">(never shown to the customer)</span></p>
              <p className="rounded-md border border-dashed border-border p-3 text-xs leading-relaxed whitespace-pre-wrap">{esc.draft}</p>
            </div>
          ) : (
            <p className="text-xs text-muted">No draft was produced.</p>
          )}
        </Section>
      ) : null}

      {result.citations.length > 0 ? (
        <Section title={`Citations (${result.citations.length})`}>
          <ul className="space-y-2">
            {result.citations.map((c, i) => (
              <li key={`${c.chunkId}-${i}`} className="rounded-md border border-border p-2.5">
                <p className="text-xs font-medium">{c.documentTitle}</p>
                <p className="text-[12.5px] text-muted">{c.section}</p>
                <blockquote className="mt-1.5 border-l-2 border-accent/40 pl-2 text-xs leading-relaxed text-muted italic">“{c.quote}”</blockquote>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {retrieval ? (
        <Section title="Retrieval" right={retrieval.coverage ? <Badge tone={retrieval.coverage.covered ? 'ok' : 'danger'}>{retrieval.coverage.covered ? 'covered' : 'not covered'}</Badge> : undefined}>
          <div className="mb-3">
            <p className="text-xs text-muted">Searched for{rewritten ? ' (rewritten from the follow-up)' : ''}</p>
            <p className={cn('mt-0.5 text-xs', rewritten && 'font-medium')}>“{retrieval.query}”</p>
          </div>
          <Meter value={retrieval.coverage.topSimilarity} threshold={retrieval.coverage.threshold} tone={retrieval.coverage.covered ? 'ok' : 'danger'} />
          <p className="mt-1.5 text-xs text-muted">
            Top similarity <span className="font-mono text-fg">{fmtSim(retrieval.coverage.topSimilarity)}</span> · threshold <span className="font-mono text-fg">{retrieval.coverage.threshold}</span>
          </p>
          {retrieval.chunks.length > 0 ? (
            <ol className="mt-3 space-y-1.5">
              {retrieval.chunks.map((c, i) => (
                <li key={c.id} className="flex items-start gap-2 text-xs">
                  <span className="mt-px flex size-4 shrink-0 items-center justify-center rounded bg-surface-2 font-mono text-[12.5px] text-muted">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate" title={c.section}>{c.section}</span>
                  <span className="shrink-0 font-mono text-muted">{fmtSim(c.similarity)}</span>
                </li>
              ))}
            </ol>
          ) : null}
          <p className="mt-2 text-[12.5px] text-muted">Embedding model: <span className="font-mono">{retrieval.embeddingModel}</span></p>
          {retrieval.embeddingModel.startsWith('local') ? (
            <Notice tone="warn" className="mt-2">
              Offline test embedder: scores are low and not comparable to a real model. Calibrate the coverage threshold once a real embedding key is set.
            </Notice>
          ) : null}
        </Section>
      ) : null}

      <Section title="Guardrails" defaultOpen={g.inputFlags.length > 0 || g.outputProblems.length > 0}>
        <dl>
          <Row k="Input flags">
            {g.inputFlags.length ? <span className="inline-flex flex-wrap justify-end gap-1">{g.inputFlags.map((f) => <Badge key={f} tone="warn">{f}</Badge>)}</span> : <span className="text-muted">none</span>}
          </Row>
          <Row k="Generation attempts">{g.generationAttempts || '—'}</Row>
          {g.stopReasons?.length ? <Row k="Model stopped because"><span className="font-mono">{g.stopReasons.join(', ')}</span></Row> : null}
          <Row k="Grounding check">{g.groundingChecked ? 'ran' : 'not run'}</Row>
        </dl>
        {g.outputProblems.length > 0 ? (
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-danger">
            {g.outputProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
      </Section>

      <Section title="Cost & timing" defaultOpen={false}>
        <dl>
          <Row k="Model calls">{result.usage.llmCalls}</Row>
          <Row k="Tokens in / out">
            {fmtNum(result.usage.inputTokens)} / {fmtNum(result.usage.outputTokens)}
          </Row>
          <Row k="Total">{fmtMs(result.timings.totalMs)}</Row>
          {result.timings.classifyMs != null ? <Row k="Classify">{fmtMs(result.timings.classifyMs)}</Row> : null}
          {result.timings.rewriteMs != null ? <Row k="Rewrite">{fmtMs(result.timings.rewriteMs)}</Row> : null}
          {result.timings.retrieveMs != null ? <Row k="Retrieve">{fmtMs(result.timings.retrieveMs)}</Row> : null}
          {result.timings.generateMs != null ? <Row k="Generate + checks">{fmtMs(result.timings.generateMs)}</Row> : null}
          <Row k="Config version">v{result.configVersion}</Row>
        </dl>
      </Section>

      {result.action === 'answer' && g.generationAttempts === 0 && !result.debug?.generation ? (
        <Section title="How this was answered" defaultOpen>
          <p className="text-[12.5px] text-muted">No model wrote this reply, so there is no raw model output. It was built directly from the knowledge base (a list of the newest pages, or the links from the previous answer). Only the classifier ran.</p>
        </Section>
      ) : null}

      {result.debug?.generation ? (
        <Section title="Raw model output" defaultOpen={false}>
          <pre className="max-h-64 overflow-auto rounded-md bg-surface-2 p-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap">{JSON.stringify(result.debug.generation, null, 2)}</pre>
        </Section>
      ) : null}
    </div>
  );
}
