'use client';

import { BookOpen, Layers, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { fmtNum, timeAgo } from '@/lib/format';
import type { KbDocument } from '@/lib/types';
import { useChunks, useDocuments, useRemoveDocument } from '@/queries/kb';
import { Badge, Button, EmptyState, ErrorNote, Modal, Section, Skeleton, Spinner } from '../ui';
import { ChunkList } from './PreviewModal';

export function DocumentsCard({ tenantId, className }: { tenantId: string; className?: string }) {
  const { data, error, isLoading } = useDocuments(tenantId);
  const removeDoc = useRemoveDocument(tenantId);
  const [viewing, setViewing] = useState<KbDocument | null>(null);
  const [deleting, setDeleting] = useState<KbDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);

  const totals = data?.reduce((a, d) => ({ chunks: a.chunks + d.chunks, tokens: a.tokens + d.tokens }), { chunks: 0, tokens: 0 });

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await removeDoc.mutateAsync(deleting.id);
      setDeleting(null);
    } catch (err) {
      setDeleteError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Documents"
      description={totals ? `${data?.length ?? 0} documents · ${fmtNum(totals.chunks)} chunks · ${fmtNum(totals.tokens)} tokens` : 'What the assistant can answer from.'}
      className={className}
    >
      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : data && data.length > 0 ? (
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[13.5px] text-muted">
                <th className="py-2.5 pr-4 font-medium">Document</th>
                <th className="px-4 py-2.5 font-medium">Chunks</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Updated</th>
                <th className="py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.map((d) => (
                <tr key={d.id} className="hover:bg-surface-2/40">
                  <td className="py-3 pr-4">
                    <p className="max-w-80 truncate font-medium">{d.title}</p>
                    <p className="flex items-center gap-1.5 text-xs text-muted">
                      {d.url ? (
                        <a href={d.url} target="_blank" rel="noopener noreferrer" className="max-w-64 truncate font-mono hover:text-accent hover:underline" title={d.url}>
                          {d.url.replace(/^https?:\/\/(www\.)?/, '')}
                        </a>
                      ) : (
                        <span className="max-w-48 truncate font-mono">{d.filename}</span>
                      )}
                      {d.kind ? <Badge>{d.kind.replace(/[_-]+/g, ' ')}</Badge> : null}
                      {d.version > 1 ? <Badge>v{d.version}</Badge> : null}
                    </p>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-muted">
                    {fmtNum(d.chunks)} <span className="text-xs">· {fmtNum(d.tokens)} tok</span>
                  </td>
                  <td className="hidden px-4 py-3 text-[14px] whitespace-nowrap text-muted sm:table-cell">{timeAgo(d.updatedAt)}</td>
                  <td className="py-3">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" icon={<Layers className="size-3.5" />} onClick={() => setViewing(d)}>
                        Chunks
                      </Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setDeleting(d)} aria-label={`Delete ${d.title}`} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={<BookOpen className="size-5" />} title="No documents yet" description="Upload a file above to build this tenant's knowledge base." />
      )}

      <ChunksModal tenantId={tenantId} doc={viewing} onClose={() => setViewing(null)} />

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete document?"
        description="Its chunks are removed from search immediately. This cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy} onClick={confirmDelete}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm">
          <span className="font-medium">{deleting?.title}</span> <span className="text-muted">({deleting?.filename})</span>
        </p>
        <ErrorNote error={deleteError} className="mt-3" />
      </Modal>
    </Section>
  );
}

function ChunksModal({ tenantId, doc, onClose }: { tenantId: string; doc: KbDocument | null; onClose: () => void }) {
  const { data, error } = useChunks(tenantId, doc?.id ?? null);
  return (
    <Modal open={Boolean(doc)} onClose={onClose} size="xl" title={doc?.title ?? ''} description={doc ? `${doc.filename} · ${doc.chunks} chunks` : undefined} footer={<Button onClick={onClose}>Close</Button>}>
      {error ? (
        <ErrorNote error={error} />
      ) : !data ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : (
        <>
          {data[0]?.embeddingModel ? <p className="mb-3 text-xs text-muted">Embedded with <span className="font-mono">{data[0].embeddingModel}</span></p> : null}
          <ChunkList chunks={data.map((c) => ({ ordinal: c.ordinal, headingPath: c.headingPath, tokens: c.tokenCount, metadata: c.metadata, text: c.text }))} />
        </>
      )}
    </Modal>
  );
}
