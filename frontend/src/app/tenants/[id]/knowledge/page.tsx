'use client';

import { useParams } from 'next/navigation';
import { CrawlRunsCard } from '@/components/kb/CrawlRunsCard';
import { DocumentsCard } from '@/components/kb/DocumentsCard';
import { JobsCard } from '@/components/kb/JobsCard';
import { SearchCard } from '@/components/kb/SearchCard';
import { UploadCard } from '@/components/kb/UploadCard';
import { WebsiteCard } from '@/components/kb/WebsiteCard';

export default function KnowledgePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="divide-y divide-border">
      <UploadCard tenantId={id} />
      <WebsiteCard tenantId={id} />
      <CrawlRunsCard tenantId={id} />
      <DocumentsCard tenantId={id} />
      <SearchCard tenantId={id} />
      <JobsCard tenantId={id} />
    </div>
  );
}
