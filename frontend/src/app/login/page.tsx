'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AuthFrame } from '@/components/AuthFrame';
import { Button, ErrorNote, Field, Input } from '@/components/ui';
import { homeFor } from '@/lib/me';
import { useLogin } from '@/queries/session';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useLogin();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    login.mutate({ email, password }, { onSuccess: ({ user }) => router.replace(homeFor(user)) });
  }

  return (
    <AuthFrame
      title="Sign in"
      description="Use the email address your invitation was sent to."
      footer={
        <Link href="/forgot-password" className="underline underline-offset-2 hover:text-fg">
          Forgot your password?
        </Link>
      }
    >
      <form onSubmit={submit} className="space-y-5">
        <Field label="Email">
          <Input type="email" autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorNote error={login.error} />
        <Button type="submit" variant="primary" loading={login.isPending} disabled={!email || !password} className="w-full">
          Sign in
        </Button>
      </form>
    </AuthFrame>
  );
}
