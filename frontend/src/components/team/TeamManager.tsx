'use client';

import { Mail, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { useState } from 'react';
import { timeAgo } from '@/lib/format';
import { ROLE_LABEL, useMe } from '@/lib/me';
import type { AccountUser, InviteResult, Role } from '@/lib/types';
import { useInviteUser, useRemoveUser, useResendInvite, useUpdateUser, useUsers } from '@/queries/users';
import { useTenants } from '@/queries/tenants';
import { Badge, Button, CopyButton, EmptyState, ErrorNote, Field, Input, Modal, Notice, Select, Skeleton, type Tone } from '../ui';

const STATUS_TONE: Record<AccountUser['status'], Tone> = { active: 'ok', invited: 'warn', disabled: 'neutral' };
const TENANT_ROLES: Role[] = ['tenant_admin', 'agent'];
const ROLE_HELP: Record<Role, string> = {
  super_admin: 'Runs the whole platform: creates tenants and manages every account.',
  tenant_admin: 'Configures the workspace and manages its team.',
  agent: 'Answers conversations that were handed to a person. Nothing else.',
};

/**
 * Invite, change and remove people. With a `tenantId` it manages that tenant's team (a tenant admin's view); without
 * one it manages every account on the platform (the super admin's view). The server enforces who may do what.
 */
export function TeamManager({ tenantId }: { tenantId?: string }) {
  const { user: me } = useMe();
  const platform = !tenantId;
  const { data, error, isLoading } = useUsers(tenantId);
  const { data: tenants } = useTenants(platform);
  const update = useUpdateUser(tenantId);
  const resend = useResendInvite(tenantId);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<AccountUser | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const tenantName = (id: string | null) => (id ? tenants?.find((t) => t.id === id)?.name ?? '…' : 'Platform');

  const actionError = update.error ?? resend.error;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[14.5px] leading-snug text-muted">
          People are invited by email and choose their own password. Changing a role or disabling someone signs them out at once.
        </p>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setInviting(true)}>
          Invite someone
        </Button>
      </div>

      <ErrorNote error={actionError} className="mb-4" />
      {link ? (
        <Notice tone="warn" className="mb-4">
          <p className="mb-1 font-medium">The invitation email could not be sent.</p>
          <p className="mb-2">Email is not set up, or the address rejected it. Send this single-use link to them yourself:</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[13px]">{link}</code>
            <CopyButton value={link} />
          </div>
        </Notice>
      ) : null}

      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : data && data.length > 0 ? (
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[13.5px] text-muted">
                <th className="py-2.5 pr-4 font-medium">Person</th>
                {platform ? <th className="px-4 py-2.5 font-medium">Workspace</th> : null}
                <th className="px-4 py-2.5 font-medium">Role</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Last sign-in</th>
                <th className="py-2.5" />
              </tr>
            </thead>
            <tbody>
              {data.map((u) => {
                const self = u.id === me?.id;
                return (
                  <tr key={u.id} className="border-b border-border align-middle">
                    <td className="py-3 pr-4">
                      <span className="block font-medium">{u.name || u.email}</span>
                      {u.name ? <span className="block text-[13.5px] text-muted">{u.email}</span> : null}
                    </td>
                    {platform ? <td className="px-4 py-3 text-fg-2">{tenantName(u.tenantId)}</td> : null}
                    <td className="px-4 py-3">
                      {self || u.role === 'super_admin' ? (
                        <span>{ROLE_LABEL[u.role]}</span>
                      ) : (
                        <Select
                          aria-label={`Role of ${u.email}`}
                          value={u.role}
                          disabled={update.isPending}
                          onChange={(e) => update.mutate({ userId: u.id, body: { role: e.target.value as 'tenant_admin' | 'agent' } })}
                          className="h-8 w-36"
                        >
                          {TENANT_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABEL[r]}
                            </option>
                          ))}
                        </Select>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={STATUS_TONE[u.status]}>{u.status}</Badge>
                    </td>
                    <td className="hidden px-4 py-3 text-muted tabular sm:table-cell">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</td>
                    <td className="py-3 text-right">
                      {self ? (
                        <span className="text-[13.5px] text-muted">You</span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          {u.status === 'invited' ? (
                            <Button size="sm" variant="ghost" icon={<Mail className="size-3.5" />} loading={resend.isPending && resend.variables === u.id} onClick={() => resend.mutate(u.id, { onSuccess: (r) => setLink(r.emailSent ? null : (r.inviteUrl ?? null)) })}>
                              Resend
                            </Button>
                          ) : null}
                          {u.status === 'disabled' ? (
                            <Button size="sm" variant="ghost" icon={<UserCheck className="size-3.5" />} disabled={update.isPending} onClick={() => update.mutate({ userId: u.id, body: { status: 'active' } })}>
                              Enable
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" icon={<UserX className="size-3.5" />} disabled={update.isPending} onClick={() => update.mutate({ userId: u.id, body: { status: 'disabled' } })}>
                              Disable
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" aria-label={`Remove ${u.email}`} icon={<Trash2 className="size-3.5" />} onClick={() => setRemoving(u)} />
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="border-t border-border">
          <EmptyState title="No one here yet" description="Invite the first person: they will get an email with a link to set their password." />
        </div>
      )}

      {inviting ? <InviteDialog tenantId={tenantId} onClose={() => setInviting(false)} onResult={(r) => setLink(r.emailSent ? null : (r.inviteUrl ?? null))} /> : null}
      {removing ? <RemoveDialog user={removing} tenantId={tenantId} onClose={() => setRemoving(null)} /> : null}
    </div>
  );
}

function InviteDialog({ tenantId, onClose, onResult }: { tenantId?: string; onClose: () => void; onResult: (r: InviteResult) => void }) {
  const platform = !tenantId;
  const { data: tenants } = useTenants(platform);
  const invite = useInviteUser(tenantId);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('agent');
  const [targetTenant, setTargetTenant] = useState('');
  const roles: Role[] = platform ? ['super_admin', 'tenant_admin', 'agent'] : TENANT_ROLES;
  const needsTenant = platform && role !== 'super_admin';
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && (!needsTenant || targetTenant);

  return (
    <Modal
      open
      onClose={invite.isPending ? () => undefined : onClose}
      title="Invite someone"
      description="They get an email with a single-use link to set a password."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={invite.isPending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={invite.isPending}
            disabled={!valid}
            onClick={() =>
              invite.mutate(
                { email: email.trim(), name: name.trim() || undefined, role, ...(needsTenant ? { tenantId: targetTenant } : {}) },
                {
                  onSuccess: (r) => {
                    onResult(r);
                    onClose();
                  },
                },
              )
            }
          >
            Send invitation
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Email">
          <Input type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />
        </Field>
        <Field label="Name" hint="Optional. They can change it when they sign up.">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Role" hint={ROLE_HELP[role]}>
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
        </Field>
        {needsTenant ? (
          <Field label="Workspace">
            <Select value={targetTenant} onChange={(e) => setTargetTenant(e.target.value)}>
              <option value="">Choose a tenant…</option>
              {(tenants ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <ErrorNote error={invite.error} />
      </div>
    </Modal>
  );
}

function RemoveDialog({ user, tenantId, onClose }: { user: AccountUser; tenantId?: string; onClose: () => void }) {
  const remove = useRemoveUser(tenantId);
  return (
    <Modal
      open
      onClose={remove.isPending ? () => undefined : onClose}
      title={`Remove ${user.name || user.email}?`}
      description="They are signed out and can no longer sign in. Replies they wrote stay in the conversations."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" icon={<Trash2 className="size-4" />} loading={remove.isPending} onClick={() => remove.mutate(user.id, { onSuccess: onClose })}>
            Remove
          </Button>
        </>
      }
    >
      <ErrorNote error={remove.error} />
    </Modal>
  );
}
