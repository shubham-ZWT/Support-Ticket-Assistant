'use client';

import { useParams } from 'next/navigation';
import { DocumentsCard } from '@/components/kb/DocumentsCard';
import { JobsCard } from '@/components/kb/JobsCard';
import { SearchCard } from '@/components/kb/SearchCard';
import { UploadCard } from '@/components/kb/UploadCard';

export default function KnowledgePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="divide-y divide-border">
      <UploadCard tenantId={id} />
      <DocumentsCard tenantId={id} />
      <SearchCard tenantId={id} />
      <JobsCard tenantId={id} />
    </div>
  );
}
