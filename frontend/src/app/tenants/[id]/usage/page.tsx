'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { BarChart } from '@/components/usage/BarChart';
import { BudgetCard } from '@/components/usage/BudgetCard';
import { ErrorNote, Notice, Section, Skeleton, Tabs, cn } from '@/components/ui';
import { fmtMicros, fmtNum, fmtTokens } from '@/lib/format';
import { useMe } from '@/lib/me';
import type { UsageRange, UsageReport, UsageTotals } from '@/lib/types';
import { useUsageReport } from '@/queries/usage';

const RANGES: { value: UsageRange; label: string }[] = [
  { value: '14d', label: 'Last 14 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
];

type Metric = 'messages' | 'tokens' | 'cost';

/** What each kind of call is for, in plain words. */
const PURPOSE: Record<string, string> = {
  generate: 'Writing answers',
  classify: 'Understanding messages',
  ground: 'Checking answers against your documents',
  rewrite: 'Rewriting follow-up questions',
  summarize: 'Summaries for hand-offs',
  query: 'Searching your documents',
  ingest: 'Indexing uploaded documents',
};

export default function UsagePage() {
  const { id } = useParams<{ id: string }>();
  const { isSuper } = useMe();
  const [range, setRange] = useState<UsageRange>('14d');
  const [metric, setMetric] = useState<Metric>('messages');
  const { data, error, isLoading, isPlaceholderData } = useUsageReport(id, range);

  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Skeleton className="h-96" />;

  const tokens = (t: { inputTokens: number; outputTokens: number }) => t.inputTokens + t.outputTokens;
  const metrics = [
    { value: 'messages' as const, label: 'Messages' },
    { value: 'tokens' as const, label: 'Tokens' },
    ...(data.showsCost ? [{ value: 'cost' as const, label: 'Cost' }] : []),
  ];
  const series = data.daily.map((d) => ({
    day: d.day,
    value: metric === 'messages' ? d.messages : metric === 'tokens' ? tokens(d) : (d.costMicros ?? 0),
  }));
  const format = (v: number) => (metric === 'messages' ? `${fmtNum(v)} ${v === 1 ? 'message' : 'messages'}` : metric === 'tokens' ? `${fmtTokens(v)} tokens` : fmtMicros(v));

  return (
    <div className="divide-y divide-border">
      <Section
        title="Overview"
        description="Real customer activity only. Test conversations from the Playground are not counted as customer messages; their usage is shown separately below."
        action={<Tabs label="Date range" value={range} onChange={setRange} options={RANGES} />}
      >
        <div className={cn('grid gap-px border border-border bg-border sm:grid-cols-2', data.showsCost ? 'lg:grid-cols-4' : 'lg:grid-cols-3', isPlaceholderData && 'opacity-60 transition-opacity')}>
          <Tile label="Customer messages" value={fmtNum(data.customer.messages)} sub={`${fmtNum(data.customer.conversations)} ${data.customer.conversations === 1 ? 'conversation' : 'conversations'}`} />
          <Tile label="Tokens used" value={fmtTokens(tokens(data.customer))} sub={`${fmtTokens(data.customer.inputTokens)} in · ${fmtTokens(data.customer.outputTokens)} out`} />
          <Tile label="Model calls" value={fmtNum(data.customer.calls)} sub={data.customer.messages ? `${(data.customer.calls / data.customer.messages).toFixed(1)} per message` : 'none yet'} />
          {data.showsCost ? <Tile label="Estimated cost" value={fmtMicros(data.customer.costMicros)} sub={data.customer.messages ? `${fmtMicros((data.customer.costMicros ?? 0) / data.customer.messages)} per message` : 'none yet'} /> : null}
        </div>
        <Playground playground={data.playground} showsCost={data.showsCost} />
      </Section>

      <KeySources report={data} />

      <BudgetCard tenantId={id} budget={data.budget} canEdit={isSuper} />

      <Section
        title="Per day"
        description={`${data.range.from} to ${data.range.to} (UTC).`}
        action={<Tabs label="Chart metric" value={metric} onChange={setMetric} options={metrics} />}
      >
        <BarChart data={series} format={format} label={`${metrics.find((m) => m.value === metric)?.label} per day`} className={cn(isPlaceholderData && 'opacity-60 transition-opacity')} />
      </Section>

      <Section title="Where it goes" description="Each message uses several model calls: understand it, search, write the answer, then check it against your documents. Includes Playground testing.">
        <Breakdown
          columns={['What for', 'Calls', 'Tokens']}
          showsCost={data.showsCost}
          rows={data.byPurpose.map((p) => ({ key: `${p.kind}-${p.purpose}`, name: PURPOSE[p.purpose] ?? p.purpose, sub: p.kind === 'embedding' ? 'estimated' : undefined, totals: p }))}
        />
      </Section>

      <Section title="By model" description="The models are chosen by the platform. Includes Playground testing.">
        <Breakdown columns={['Model', 'Calls', 'Tokens']} showsCost={data.showsCost} rows={data.byModel.map((m) => ({ key: m.model, name: m.name, sub: m.model === m.name ? undefined : m.model, totals: m }))} />
        {data.showsCost && data.hasEstimates ? (
          <Notice tone="accent" className="mt-4">
            Costs are estimates worked out from token counts and published prices. Document search is counted by size because providers do not report it, so check the totals against your provider’s invoice.
          </Notice>
        ) : null}
      </Section>
    </div>
  );
}

/** Whose Anthropic key paid. Shown once a workspace has used its own key; the platform's price stays private to the platform. */
function KeySources({ report }: { report: UsageReport }) {
  const { platform, own } = report.bySource;
  if (own.calls === 0) return null;
  const row = (name: string, t: UsageTotals, cost: string) => (
    <tr key={name} className="border-b border-border">
      <td className="py-3 pr-4 font-medium">{name}</td>
      <td className="px-4 py-3 text-right tabular">{fmtNum(t.calls)}</td>
      <td className="px-4 py-3 text-right tabular">{fmtTokens(t.inputTokens + t.outputTokens)}</td>
      <td className="py-3 pl-4 text-right tabular">{cost}</td>
    </tr>
  );
  return (
    <Section title="Whose key" description="Usage on your own Anthropic key is billed to you by Anthropic. Usage on the platform key counts toward the monthly budget below. Includes Playground testing.">
      <div className="overflow-x-auto border-t border-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-[13.5px] text-muted">
              <th className="py-2.5 pr-4 font-medium">Key</th>
              <th className="px-4 py-2.5 text-right font-medium">Calls</th>
              <th className="px-4 py-2.5 text-right font-medium">Tokens</th>
              <th className="py-2.5 pl-4 text-right font-medium">Cost</th>
            </tr>
          </thead>
          <tbody>
            {row('Your Anthropic key', own, fmtMicros(own.costMicros))}
            {row('Platform key', platform, report.showsCost ? fmtMicros(platform.costMicros) : '—')}
          </tbody>
        </table>
      </div>
      <Notice tone="accent" className="mt-4">
        The cost of your own key is an estimate from token counts and Anthropic&apos;s published prices. Check it against your Anthropic invoice.
      </Notice>
    </Section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-bg px-5 py-4">
      <p className="text-[13.5px] text-muted">{label}</p>
      <p className="mt-1 text-[26px] leading-8 font-semibold tracking-[-0.028em] tabular">{value}</p>
      {sub ? <p className="mt-0.5 text-[13.5px] text-muted tabular">{sub}</p> : null}
    </div>
  );
}

/** Test chats use real tokens and count toward the budget, so they are shown, just never as customer traffic. */
function Playground({ playground, showsCost }: { playground: UsageTotals; showsCost: boolean }) {
  if (playground.calls === 0) return null;
  return (
    <p className="mt-4 text-[14px] leading-snug text-muted">
      Playground testing in this period: {fmtNum(playground.calls)} model calls, {fmtTokens(playground.inputTokens + playground.outputTokens)} tokens{showsCost ? `, ${fmtMicros(playground.costMicros)}` : ''}. It counts toward the monthly budget but not toward customer messages.
    </p>
  );
}

interface BreakdownRow {
  key: string;
  name: string;
  sub?: string;
  totals: UsageTotals;
}

function Breakdown({ columns, rows, showsCost }: { columns: [string, string, string]; rows: BreakdownRow[]; showsCost: boolean }) {
  if (rows.length === 0) return <p className="text-[14.5px] text-muted">Nothing recorded in this period yet.</p>;
  const total = rows.reduce((n, r) => n + (r.totals.costMicros ?? 0), 0);
  return (
    <div className="overflow-x-auto border-t border-border">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[13.5px] text-muted">
            <th className="py-2.5 pr-4 font-medium">{columns[0]}</th>
            <th className="px-4 py-2.5 text-right font-medium">{columns[1]}</th>
            <th className="px-4 py-2.5 text-right font-medium">{columns[2]}</th>
            {showsCost ? <th className="py-2.5 pl-4 text-right font-medium">Cost</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-border">
              <td className="py-3 pr-4">
                <span className="block">{r.name}</span>
                {r.sub ? <span className="block font-mono text-[12.5px] text-muted">{r.sub}</span> : null}
              </td>
              <td className="px-4 py-3 text-right tabular">{fmtNum(r.totals.calls)}</td>
              <td className="px-4 py-3 text-right tabular" title={`${fmtNum(r.totals.inputTokens)} in · ${fmtNum(r.totals.outputTokens)} out`}>
                {fmtTokens(r.totals.inputTokens + r.totals.outputTokens)}
              </td>
              {showsCost ? (
                <td className="py-3 pl-4 text-right tabular">
                  {fmtMicros(r.totals.costMicros)}
                  {total > 0 ? <span className="ml-2 text-muted">{Math.round(((r.totals.costMicros ?? 0) / total) * 100)}%</span> : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
