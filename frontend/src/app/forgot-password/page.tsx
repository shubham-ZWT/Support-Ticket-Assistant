'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { Button, ErrorNote, Field, Input, Notice } from '@/components/ui';
import { useForgotPassword } from '@/queries/session';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const forgot = useForgotPassword();

  return (
    <AuthFrame
      title="Reset your password"
      description="We will email you a link to choose a new one."
      footer={
        <Link href="/login" className="underline underline-offset-2 hover:text-fg">
          Back to sign in
        </Link>
      }
    >
      {forgot.isSuccess ? (
        <Notice tone="ok">If that address has an account, a reset link is on its way. It works once and expires in an hour.</Notice>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            forgot.mutate(email);
          }}
          className="space-y-5"
        >
          <Field label="Email">
            <Input type="email" autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <ErrorNote error={forgot.error} />
          <Button type="submit" variant="primary" loading={forgot.isPending} disabled={!email} className="w-full">
            Send reset link
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}
