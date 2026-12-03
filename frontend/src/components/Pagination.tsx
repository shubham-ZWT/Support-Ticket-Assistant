'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './ui';

/** "Showing 16–30 of 47" with Previous / Next. Renders nothing when everything fits on one page. */
export function Pagination({ page, pageSize, total, totalPages, loading, onPage }: { page: number; pageSize: number; total: number; totalPages: number; loading?: boolean; onPage: (page: number) => void }) {
  if (total <= pageSize) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <nav aria-label="Pagination" className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-[14px] text-muted tabular" aria-live="polite">
        Showing {from}–{to} of {total}
      </p>
      <div className="flex items-center gap-2">
        <span className="mr-1 text-[14px] text-muted tabular">
          Page {page} of {totalPages}
        </span>
        <Button size="sm" icon={<ChevronLeft className="size-4" />} disabled={page <= 1 || loading} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button size="sm" disabled={page >= totalPages || loading} onClick={() => onPage(page + 1)}>
          Next <ChevronRight className="size-4" />
        </Button>
      </div>
    </nav>
  );
}
