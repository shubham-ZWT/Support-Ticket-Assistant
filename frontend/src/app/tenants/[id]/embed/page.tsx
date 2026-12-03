'use client';

import { useParams } from 'next/navigation';
import { AppearanceCard } from '@/components/embed/AppearanceCard';
import { InstallCard } from '@/components/embed/InstallCard';
import { KeysCard } from '@/components/embed/KeysCard';
import { ModelsCard } from '@/components/embed/ModelsCard';

export default function EmbedPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="divide-y divide-border">
      <InstallCard tenantId={id} />
      <KeysCard tenantId={id} />
      <AppearanceCard tenantId={id} />
      <ModelsCard tenantId={id} />
    </div>
  );
}
