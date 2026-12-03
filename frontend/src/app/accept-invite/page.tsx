'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { SetPasswordForm } from '@/components/SetPasswordForm';
import { Notice } from '@/components/ui';
import { homeFor } from '@/lib/me';
import { useAcceptInvite } from '@/queries/session';

function Accept() {
  const router = useRouter();
  const token = useSearchParams().get('token');
  const accept = useAcceptInvite();
  return (
    <AuthFrame title="Welcome" description="Choose a password to activate your account. You will be signed in straight away.">
      {token ? (
        <SetPasswordForm
          withName
          submitLabel="Activate account"
          busy={accept.isPending}
          error={accept.error}
          onSubmit={(password, name) => accept.mutate({ token, password, name }, { onSuccess: ({ user }) => router.replace(homeFor(user)) })}
        />
      ) : (
        <Notice tone="warn">
          This page needs the link from your invitation email. <Link href="/login" className="underline">Sign in</Link> if you already have an account.
        </Notice>
      )}
    </AuthFrame>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense>
      <Accept />
    </Suspense>
  );
}
