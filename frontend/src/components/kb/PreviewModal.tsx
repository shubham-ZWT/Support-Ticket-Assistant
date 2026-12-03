'use client';

import { fmtNum } from '@/lib/format';
import type { ChunkRow, PreviewResult } from '@/lib/types';
import { Badge, Button, Modal, Notice } from '../ui';

export function ChunkBadges({ metadata }: { metadata: ChunkRow['metadata'] }) {
  return (
    <>
      {metadata.hasTable ? <Badge tone="accent">table</Badge> : null}
      {metadata.hasCode ? <Badge tone="accent">code</Badge> : null}
      {metadata.split ? <Badge>split</Badge> : null}
    </>
  );
}

export function ChunkList({
  chunks,
}: {
  chunks: { ordinal: number; headingPath: string; tokens: number; metadata: ChunkRow['metadata']; text: string }[];
}) {
  return (
    <div className="divide-y divide-border rounded-md border border-border">
      {chunks.map((c) => (
        <details key={c.ordinal} className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-surface-2/60">
            <span className="w-7 shrink-0 font-mono text-xs text-muted">#{c.ordinal}</span>
            <span className="min-w-0 flex-1 truncate text-sm">{c.headingPath || <em className="text-muted">(no heading)</em>}</span>
            <ChunkBadges metadata={c.metadata} />
            <span className="w-16 shrink-0 text-right text-xs text-muted">{fmtNum(c.tokens)} tok</span>
          </summary>
          <pre className="max-h-72 overflow-auto border-t border-border bg-surface-2/50 px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap">{c.text}</pre>
        </details>
      ))}
    </div>
  );
}

export function PreviewModal({ data, onClose }: { data: { filename: string; result: PreviewResult } | null; onClose: () => void }) {
  const r = data?.result;
  const tokens = r?.chunks.reduce((n, c) => n + c.tokens, 0) ?? 0;
  return (
    <Modal
      open={Boolean(data)}
      onClose={onClose}
      size="xl"
      title={r ? `Preview: ${r.title}` : 'Preview'}
      description={data?.filename}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {r ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Badge tone="accent">{r.chunkCount} chunks</Badge>
            <Badge>{fmtNum(tokens)} tokens</Badge>
            <Badge>avg {r.chunkCount ? Math.round(tokens / r.chunkCount) : 0} tok / chunk</Badge>
          </div>
          {r.warnings.length > 0 ? (
            <Notice tone="warn">
              {r.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </Notice>
          ) : null}
          {r.chunkCount === 0 ? <Notice tone="warn">No text could be extracted from this file.</Notice> : <ChunkList chunks={r.chunks} />}
        </div>
      ) : null}
    </Modal>
  );
}
