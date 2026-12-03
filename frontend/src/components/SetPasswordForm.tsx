'use client';

import { useState } from 'react';
import { Button, ErrorNote, Field, Input } from '@/components/ui';

/** New-password form shared by "accept invitation" and "reset password". `onSubmit` is the mutation to run. */
export function SetPasswordForm({ withName, submitLabel, busy, error, onSubmit }: { withName?: boolean; submitLabel: string; busy: boolean; error: unknown; onSubmit: (password: string, name?: string) => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');

  const tooShort = password.length > 0 && password.length < 10;
  const mismatch = again.length > 0 && again !== password;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(password, withName && name.trim() ? name.trim() : undefined);
      }}
      className="space-y-5"
    >
      {withName ? (
        <Field label="Your name">
          <Input autoFocus autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      ) : null}
      <Field label="Password" hint="At least 10 characters. A few random words works well.">
        <Input type="password" autoFocus={!withName} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Field label="Repeat password">
        <Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
      </Field>
      {tooShort ? <p className="text-[13.5px] text-muted">Keep going: {10 - password.length} more character{10 - password.length === 1 ? '' : 's'}.</p> : null}
      {mismatch ? <p className="text-[13.5px] text-danger">The two passwords do not match.</p> : null}
      <ErrorNote error={error} />
      <Button type="submit" variant="primary" loading={busy} disabled={password.length < 10 || password !== again} className="w-full">
        {submitLabel}
      </Button>
    </form>
  );
}
