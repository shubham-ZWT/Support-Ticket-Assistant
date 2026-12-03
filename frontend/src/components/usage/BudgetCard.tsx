'use client';

import { useState } from 'react';
import { fmtMicros, fmtPct } from '@/lib/format';
import type { UsageReport } from '@/lib/types';
import { useSetBudget } from '@/queries/usage';
import { Badge, Button, ErrorNote, Field, Input, Meter, Notice, Section } from '../ui';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });

/**
 * This month's AI allowance. The tenant's own team sees how much of it is used (a percentage), never the dollar
 * amounts. The platform operator sees and sets the amounts.
 */
export function BudgetCard({ tenantId, budget, canEdit }: { tenantId: string; budget: UsageReport['budget']; canEdit: boolean }) {
  const hasLimit = budget.state !== 'none';
  const used = Math.min(1, (budget.pct ?? 0) / 100);
  const tone = budget.state === 'exhausted' ? 'danger' : budget.state === 'warning' ? 'warn' : 'accent';

  return (
    <Section
      title="Monthly budget"
      description={canEdit ? 'The most the AI assistant may spend for this tenant each calendar month (UTC). At the limit it pauses and chats go straight to the tenant’s team.' : 'The assistant’s allowance for this month. It resets on the 1st.'}
      action={hasLimit ? <Badge tone={budget.state === 'exhausted' ? 'danger' : budget.state === 'warning' ? 'warn' : 'ok'}>{budget.state === 'exhausted' ? 'Paused' : budget.state === 'warning' ? 'Nearly used' : 'On track'}</Badge> : <Badge tone="neutral">No limit</Badge>}
    >
      {hasLimit ? (
        <div className="max-w-xl">
          <div className="mb-2 flex items-baseline justify-between gap-4">
            <p className="text-[28px] leading-8 font-semibold tracking-[-0.028em] tabular">
              {fmtPct(budget.pct)} <span className="text-[14px] font-normal tracking-normal text-muted">used</span>
            </p>
            {budget.monthlyMicros != null ? (
              <p className="text-[14.5px] text-fg-2 tabular">
                {fmtMicros(budget.spentMicros)} of {fmtMicros(budget.monthlyMicros)}
              </p>
            ) : null}
          </div>
          <Meter value={used} tone={tone} threshold={budget.alertPct / 100} />
          <p className="mt-2 text-[13.5px] text-muted">
            Resets {fmtDate(budget.resetsAt)} · warning at {budget.alertPct}%
          </p>
          {budget.state === 'exhausted' ? (
            <Notice tone="warn" className="mt-4">
              <p className="mb-0.5 font-medium">The assistant is paused</p>
              <p className="leading-relaxed">New chats go straight to the team until {fmtDate(budget.resetsAt)}{canEdit ? ', or until you raise the limit' : ''}. Nothing is lost: visitors still reach a person.</p>
            </Notice>
          ) : null}
        </div>
      ) : canEdit ? (
        <p className="text-[14.5px] text-muted">No limit is set: the assistant answers whatever it costs. Set one below.</p>
      ) : (
        <p className="text-[14.5px] text-muted">There is no monthly limit on this workspace.</p>
      )}

      {canEdit ? <BudgetEditor tenantId={tenantId} budget={budget} /> : null}
    </Section>
  );
}

function BudgetEditor({ tenantId, budget }: { tenantId: string; budget: UsageReport['budget'] }) {
  const save = useSetBudget(tenantId);
  const [usd, setUsd] = useState(budget.monthlyMicros != null ? String(budget.monthlyMicros / 1_000_000) : '');
  const [alertPct, setAlertPct] = useState(String(budget.alertPct));
  const amount = Number(usd);
  const pct = Number(alertPct);
  const valid = usd.trim() !== '' && amount > 0 && amount <= 1_000_000 && Number.isInteger(pct) && pct >= 1 && pct <= 100;

  return (
    <form
      className="mt-6 flex max-w-xl flex-wrap items-end gap-4 border-t border-border pt-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate({ monthlyUsd: amount, alertPct: pct });
      }}
    >
      <Field label="Monthly limit (USD)" className="w-40">
        <Input type="number" inputMode="decimal" min="0.01" step="0.01" value={usd} onChange={(e) => setUsd(e.target.value)} placeholder="100" />
      </Field>
      <Field label="Warn at (%)" className="w-28">
        <Input type="number" inputMode="numeric" min="1" max="100" step="1" value={alertPct} onChange={(e) => setAlertPct(e.target.value)} />
      </Field>
      <Button type="submit" variant="primary" loading={save.isPending} disabled={!valid}>
        Save budget
      </Button>
      {budget.state !== 'none' ? (
        <Button
          variant="ghost"
          disabled={save.isPending}
          onClick={() => {
            setUsd('');
            save.mutate({ monthlyUsd: null });
          }}
        >
          Remove limit
        </Button>
      ) : null}
      {save.isSuccess ? <span className="text-[14.5px] text-ok">Saved</span> : null}
      <ErrorNote error={save.error} className="w-full" />
    </form>
  );
}
