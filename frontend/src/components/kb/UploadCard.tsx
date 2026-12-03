'use client';

import { Eye, FileText, Upload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { formatBytes } from '@/lib/format';
import type { PreviewResult } from '@/lib/types';
import { usePreviewDocument, useUploadDocuments } from '@/queries/kb';
import { Button, ErrorNote, Notice, Section, cn } from '../ui';
import { PreviewModal } from './PreviewModal';

const ALLOWED = ['.md', '.markdown', '.docx', '.pdf'];
const MAX_FILES = 10;
const MAX_BYTES = 25 * 1024 * 1024;

export function UploadCard({ tenantId }: { tenantId: string }) {
  const uploadDocs = useUploadDocuments(tenantId);
  const previewDoc = usePreviewDocument(tenantId);
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ filename: string; result: PreviewResult } | null>(null);

  function add(list: FileList | File[]) {
    const rejected: string[] = [];
    const next = [...files];
    for (const f of Array.from(list)) {
      const ext = f.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? '';
      if (!ALLOWED.includes(ext)) rejected.push(`${f.name}: unsupported type (use ${ALLOWED.join(', ')})`);
      else if (f.size > MAX_BYTES) rejected.push(`${f.name}: larger than ${formatBytes(MAX_BYTES)}`);
      else if (next.length >= MAX_FILES) rejected.push(`${f.name}: at most ${MAX_FILES} files at a time`);
      else if (!next.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
    }
    setProblems(rejected);
    setFiles(next);
  }

  async function runPreview(file: File) {
    setPreviewing(file.name);
    setError(null);
    try {
      const result = await previewDoc.mutateAsync(file);
      setPreview({ filename: file.name, result });
    } catch (err) {
      setError(err);
    } finally {
      setPreviewing(null);
    }
  }

  async function upload() {
    setUploading(true);
    setError(null);
    try {
      await uploadDocs.mutateAsync(files);
      setFiles([]);
    } catch (err) {
      setError(err);
    } finally {
      setUploading(false);
    }
  }

  return (
    <Section title="Add documents" description="Markdown, Word and PDF. Each file is split into sections, embedded and indexed for this tenant only.">
      <div>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            add(e.dataTransfer.files);
          }}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
          role="button"
          tabIndex={0}
          className={cn(
            'flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-6 py-10 text-center transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
            dragging ? 'border-accent bg-accent-soft' : 'border-border hover:border-muted hover:bg-surface-2/50',
          )}
        >
          <Upload className="mb-2 size-5 text-muted" aria-hidden />
          <p className="text-sm font-medium">Drop files here, or click to browse</p>
          <p className="mt-0.5 text-xs text-muted">.md · .docx · .pdf — up to {MAX_FILES} files, {formatBytes(MAX_BYTES)} each</p>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            accept={ALLOWED.join(',')}
            onChange={(e) => {
              if (e.target.files) add(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {problems.length > 0 ? (
          <Notice tone="warn" className="mt-3">
            {problems.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </Notice>
        ) : null}

        {files.length > 0 ? (
          <ul className="mt-4 divide-y divide-border rounded-md border border-border">
            {files.map((f) => (
              <li key={`${f.name}-${f.size}`} className="flex items-center gap-3 px-3 py-2">
                <FileText className="size-4 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm">{f.name}</span>
                <span className="text-xs text-muted">{formatBytes(f.size)}</span>
                <Button size="sm" variant="ghost" icon={<Eye className="size-3.5" />} loading={previewing === f.name} onClick={() => runPreview(f)}>
                  Preview chunks
                </Button>
                <button
                  onClick={() => setFiles((cur) => cur.filter((x) => x !== f))}
                  className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
                  aria-label={`Remove ${f.name}`}
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        <ErrorNote error={error} className="mt-3" />

        {files.length > 0 ? (
          <div className="mt-4 flex items-center justify-between">
            <p className="text-xs text-muted">Preview shows exactly how a file will be chunked, without storing anything.</p>
            <Button variant="primary" icon={<Upload className="size-4" />} loading={uploading} onClick={upload}>
              Upload {files.length} {files.length === 1 ? 'file' : 'files'}
            </Button>
          </div>
        ) : null}
      </div>

      <PreviewModal data={preview} onClose={() => setPreview(null)} />
    </Section>
  );
}
