'use client';

import { Cpu } from 'lucide-react';
import { ErrorNote, Section, Skeleton } from '@/components/ui';
import { useModels } from '@/queries/usage';

/** The models this workspace runs on. Read-only: the platform chooses them, so there is nothing to change here. */
export function ModelsCard({ tenantId }: { tenantId: string }) {
  const { data, error } = useModels(tenantId);
  return (
    <Section title="Models in use" description="What powers the assistant on your website. These are managed for you, and you can see what each one is used for.">
      {error ? (
        <ErrorNote error={error} />
      ) : !data ? (
        <Skeleton className="h-24" />
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {data.map((m) => (
            <li key={m.role} className="flex items-start gap-4 py-4">
              <Cpu className="mt-0.5 size-[18px] shrink-0 text-muted" strokeWidth={1.75} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-medium">{m.label}</p>
                <p className="mt-0.5 text-[14px] leading-snug text-muted">{m.description}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[14.5px] font-medium">{m.name}</p>
                {m.name !== m.id ? <p className="font-mono text-[12.5px] text-muted">{m.id}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
