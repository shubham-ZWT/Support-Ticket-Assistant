'use client';

import { Search } from 'lucide-react';
import { useState } from 'react';
import { fmtMs, fmtSim } from '@/lib/format';
import type { SearchMode, SearchResult } from '@/lib/types';
import { useSearchKb } from '@/queries/kb';
import { Badge, Button, EmptyState, ErrorNote, Input, Meter, Notice, Section, Select } from '../ui';

const MODE_HINT: Record<SearchMode, string> = {
  hybrid: 'Meaning + exact words, fused with reciprocal rank fusion (what the assistant uses)',
  vector: 'Meaning only (embeddings)',
  keyword: 'Exact words only (full-text)',
};

export function SearchCard({ tenantId }: { tenantId: string }) {
  const searchKb = useSearchKb(tenantId);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('hybrid');
  const [topK, setTopK] = useState(5);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await searchKb.mutateAsync({ query: query.trim(), mode, topK }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Test retrieval" description="See what the search returns for a question, before the AI writes anything. Needs no AI key.">
      <div>
        <form onSubmit={run} className="flex flex-wrap gap-2">
          <Input className="min-w-64 flex-1" placeholder="Ask a question your documents should answer…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Select className="w-32" value={mode} onChange={(e) => setMode(e.target.value as SearchMode)} aria-label="Search mode">
            <option value="hybrid">Hybrid</option>
            <option value="vector">Vector</option>
            <option value="keyword">Keyword</option>
          </Select>
          <Select className="w-24" value={topK} onChange={(e) => setTopK(Number(e.target.value))} aria-label="Results">
            {[3, 5, 8, 10].map((n) => (
              <option key={n} value={n}>
                Top {n}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="primary" icon={<Search className="size-4" />} loading={busy} disabled={!query.trim()}>
            Search
          </Button>
        </form>
        <p className="mt-2 text-xs text-muted">{MODE_HINT[mode]}</p>

        <ErrorNote error={error} className="mt-3" />

        {result ? (
          <div className="mt-4 space-y-3">
            {result.embeddingModel.startsWith('local') ? (
              <Notice tone="warn">
                The backend is using the offline test embedder (<span className="font-mono">{result.embeddingModel}</span>). It matches words, not meaning, so similarity scores are low and the coverage gate will often say &quot;not covered&quot;. For real results set a Gemini, Voyage or OpenAI key in <span className="font-mono">backend/.env</span>; for a quick test, lower the coverage threshold to about 0.1 in Settings.
              </Notice>
            ) : null}
            <div className="rounded-md border border-border bg-surface-2/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">Coverage gate</span>
                  {mode === 'keyword' ? (
                    <Badge>n/a for keyword mode</Badge>
                  ) : (
                    <Badge tone={result.coverage.covered ? 'ok' : 'danger'}>{result.coverage.covered ? 'Covered: would answer' : 'Not covered: would escalate'}</Badge>
                  )}
                </div>
                <span className="text-xs text-muted">
                  {fmtMs(result.timings.totalMs)} · <span className="font-mono">{result.embeddingModel}</span>
                </span>
              </div>
              {mode !== 'keyword' ? (
                <div className="mt-2">
                  <Meter value={result.coverage.topSimilarity} threshold={result.coverage.threshold} tone={result.coverage.covered ? 'ok' : 'danger'} />
                  <p className="mt-1.5 text-xs text-muted">
                    Top similarity <span className="font-mono text-fg">{fmtSim(result.coverage.topSimilarity)}</span> vs threshold <span className="font-mono text-fg">{result.coverage.threshold}</span>
                  </p>
                </div>
              ) : null}
            </div>

            {result.chunks.length === 0 ? (
              <EmptyState title="No matching chunks" description="Nothing in this tenant's knowledge base matched. Check that documents finished ingesting." />
            ) : (
              <ol className="divide-y divide-border rounded-md border border-border">
                {result.chunks.map((c, i) => (
                  <li key={c.id} className="px-3 py-3">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded bg-surface-2 font-mono text-[12.5px] text-muted">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{c.headingPath || c.documentTitle}</p>
                        <p className="text-xs text-muted">{c.documentTitle}</p>
                        <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted whitespace-pre-line">{c.text}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {c.vectorRank != null ? <Badge tone="accent">vector #{c.vectorRank}</Badge> : null}
                          {c.keywordRank != null ? <Badge tone="accent">keyword #{c.keywordRank}</Badge> : null}
                          <Badge>similarity {fmtSim(c.similarity)}</Badge>
                          <Badge>fused {c.fusedScore.toFixed(4)}</Badge>
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : null}
      </div>
    </Section>
  );
}
