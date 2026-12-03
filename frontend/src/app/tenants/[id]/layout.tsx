'use client';

import { useParams, usePathname } from 'next/navigation';
import { Badge, ErrorNote, PageHeader, Skeleton } from '@/components/ui';
import { useTenant } from '@/queries/tenants';
import { SECTIONS } from '@/lib/sections';

/** Navigation lives in the sidebar. This gives every tenant page the same header: who it is for, and what the page is. */
export default function TenantLayout({ children }: { children: React.ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const section = SECTIONS.find((s) => s.slug === pathname.split('/')[3]);
  const { data, error } = useTenant(id);

  if (error) return <ErrorNote error={error} />;

  return (
    <>
      <PageHeader
        title={section?.label ?? 'Tenant'}
        description={section?.description}
        eyebrow={
          data ? (
            <>
              <span className="font-medium text-fg-2">{data.tenant.name}</span>
              <span className="font-mono text-[13.5px] break-all">{data.tenant.slug}</span>
              {data.config ? <Badge tone="neutral">config v{data.config.version}</Badge> : null}
            </>
          ) : (
            <Skeleton className="h-5 w-56" />
          )
        }
      />
      {children}
    </>
  );
}
