'use client';

import { useState } from 'react';
import { useChangePassword } from '@/queries/session';
import { Button, ErrorNote, Field, Input, Modal, Notice } from './ui';

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useChangePassword();
  const valid = current.length > 0 && next.length >= 10 && next === again;

  return (
    <Modal
      open
      onClose={onClose}
      title="Change password"
      description="Your other signed-in sessions will be signed out."
      footer={
        change.isSuccess ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={change.isPending} disabled={!valid} onClick={() => change.mutate({ currentPassword: current, newPassword: next })}>
              Change password
            </Button>
          </>
        )
      }
    >
      {change.isSuccess ? (
        <Notice tone="ok">Password changed.</Notice>
      ) : (
        <div className="space-y-4">
          <Field label="Current password">
            <Input type="password" autoFocus autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Field label="New password" hint="At least 10 characters.">
            <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <Field label="Repeat new password" error={again && again !== next ? 'The two passwords do not match.' : null}>
            <Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          </Field>
          <ErrorNote error={change.error} />
        </div>
      )}
    </Modal>
  );
}
