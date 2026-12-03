'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { SetPasswordForm } from '@/components/SetPasswordForm';
import { Notice } from '@/components/ui';
import { useResetPassword } from '@/queries/session';

function Reset() {
  const token = useSearchParams().get('token');
  const reset = useResetPassword();
  return (
    <AuthFrame title="Choose a new password" footer={<Link href="/login" className="underline underline-offset-2 hover:text-fg">Back to sign in</Link>}>
      {reset.isSuccess ? (
        <Notice tone="ok">Your password has been changed and every other session was signed out. You can sign in now.</Notice>
      ) : token ? (
        <SetPasswordForm submitLabel="Change password" busy={reset.isPending} error={reset.error} onSubmit={(password) => reset.mutate({ token, password })} />
      ) : (
        <Notice tone="warn">This page needs the link from your reset email. <Link href="/forgot-password" className="underline">Ask for a new one</Link>.</Notice>
      )}
    </AuthFrame>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <Reset />
    </Suspense>
  );
}
