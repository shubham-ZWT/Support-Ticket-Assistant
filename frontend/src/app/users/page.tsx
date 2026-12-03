'use client';

import { TeamManager } from '@/components/team/TeamManager';
import { PageHeader } from '@/components/ui';

/** Super admin only (the shell redirects anyone else, and the API refuses them). */
export default function PeoplePage() {
  return (
    <>
      <PageHeader title="People" description="Every account on the platform: your own team of super admins, and the admins and agents of each tenant." />
      <TeamManager />
    </>
  );
}
