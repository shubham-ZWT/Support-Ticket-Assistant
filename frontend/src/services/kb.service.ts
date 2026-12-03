import { http } from '@/lib/http';
import type { ChunkRow, IngestionJob, KbDocument, PreviewResult, SearchMode, SearchResult } from '@/lib/types';

const base = (tenantId: string) => `/admin/tenants/${tenantId}/kb`;
/** Uploads can be large and slow: no client-side timeout. */
const UPLOAD = { timeout: 0 } as const;

export const kbService = {
  documents: (tenantId: string) => http.get<KbDocument[]>(`${base(tenantId)}/documents`).then((r) => r.data),
  chunks: (tenantId: string, docId: string) => http.get<ChunkRow[]>(`${base(tenantId)}/documents/${docId}/chunks`).then((r) => r.data),
  removeDocument: (tenantId: string, docId: string) => http.delete(`${base(tenantId)}/documents/${docId}`).then(() => undefined),
  jobs: (tenantId: string) => http.get<IngestionJob[]>(`${base(tenantId)}/jobs`).then((r) => r.data),
  upload: (tenantId: string, files: File[]) => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    return http.post(`${base(tenantId)}/documents`, form, UPLOAD).then((r) => r.data);
  },
  preview: (tenantId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return http.post<PreviewResult>(`${base(tenantId)}/preview`, form, UPLOAD).then((r) => r.data);
  },
  search: (tenantId: string, body: { query: string; mode: SearchMode; topK: number }) => http.post<SearchResult>(`${base(tenantId)}/search`, body).then((r) => r.data),
};
