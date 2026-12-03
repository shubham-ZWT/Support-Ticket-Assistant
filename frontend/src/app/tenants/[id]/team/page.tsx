'use client';

import { useParams } from 'next/navigation';
import { TeamManager } from '@/components/team/TeamManager';

export default function TeamPage() {
  const { id } = useParams<{ id: string }>();
  return <TeamManager tenantId={id} />;
}
