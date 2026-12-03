'use client';

import { KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, CopyButton, EmptyState, ErrorNote, Field, Input, Modal, Notice, Section, Skeleton, Textarea, cn } from '@/components/ui';
import { useApiKeys, useCreateApiKey, useRevokeApiKey, useUpdateApiKey } from '@/queries/embed';
import { fmtNum, timeAgo } from '@/lib/format';
import type { ApiKeyCreated, ApiKeyKind, ApiKeyRow } from '@/lib/types';

const DEFAULTS: Record<ApiKeyKind, { rate: number; cap: number }> = {
  publishable: { rate: 30, cap: 1000 },
  secret: { rate: 300, cap: 20000 },
};

const parseOrigins = (s: string) => s.split(/[,\n\s]+/).map((o) => o.trim()).filter(Boolean);

export function KeysCard({ tenantId, className }: { tenantId: string; className?: string }) {
  const { data, error, isLoading } = useApiKeys(tenantId);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ApiKeyRow | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyRow | null>(null);
  const [secret, setSecret] = useState<ApiKeyCreated | null>(null);

  return (
    <Section
      id="keys"
      className={className}
      title="API keys"
      description="Publishable keys go in your website's embed code. Secret keys are for your own servers and are never shown again."
      action={
        <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
          New key
        </Button>
      }
    >
      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : data && data.length > 0 ? (
        <ul className="divide-y divide-border border-t border-border">
          {data.map((k) => (
            <li key={k.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-medium tracking-[-0.011em]">{k.name}</span>
                  <Badge tone={k.kind === 'publishable' ? 'accent' : 'warn'}>{k.kind === 'publishable' ? 'Publishable' : 'Secret'}</Badge>
                  <span className="font-mono text-[13.5px] text-muted">{k.prefix}…</span>
                </div>
                <p className="mt-1 text-[14px] text-muted">
                  {k.kind === 'publishable' ? (
                    k.allowedOrigins.length ? (
                      <span className="font-mono text-[13.5px]">{k.allowedOrigins.join('  ·  ')}</span>
                    ) : (
                      'No allowed origins'
                    )
                  ) : (
                    'Server-side only. Rejected if sent from a browser.'
                  )}
                </p>
                <p className="mt-0.5 text-[14px] text-muted tabular">
                  {fmtNum(k.messagesToday)} / {fmtNum(k.dailyMessageCap)} messages today · {k.rateLimitPerMin}/min · {k.lastUsedAt ? `used ${timeAgo(k.lastUsedAt)}` : 'never used'}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(k)}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" className="text-danger hover:text-danger" icon={<Trash2 className="size-3.5" />} onClick={() => setRevoking(k)}>
                  Revoke
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={<KeyRound className="size-5" />}
          title="No keys yet"
          description="Create a publishable key, list the websites that may use it, and you will get an embed snippet."
          action={
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              New key
            </Button>
          }
        />
      )}

      <KeyDialog
        open={creating}
        tenantId={tenantId}
        onClose={() => setCreating(false)}
        onDone={async (created) => {
          setCreating(false);
          if (created.kind === 'secret') setSecret(created);
        }}
      />
      {editing ? (
        <KeyDialog
          open
          tenantId={tenantId}
          existing={editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
          }}
        />
      ) : null}
      <RevokeDialog
        tenantId={tenantId}
        keyRow={revoking}
        onClose={() => setRevoking(null)}
        onDone={async () => {
          setRevoking(null);
        }}
      />
      <Modal
        open={!!secret}
        onClose={() => setSecret(null)}
        title="Copy your secret key"
        description="This is the only time it will be shown."
        footer={<Button variant="primary" onClick={() => setSecret(null)}>I have copied it</Button>}
      >
        <div className="space-y-3">
          <code className="block rounded-lg border border-border bg-surface-2 px-3 py-2.5 font-mono text-[13.5px] break-all">{secret?.apiKey}</code>
          <CopyButton value={secret?.apiKey ?? ''} label="Copy key" />
          <Notice tone="warn">Keep it on your server. Never put a secret key in website code. Browsers are blocked from using it.</Notice>
        </div>
      </Modal>
    </Section>
  );
}

function KeyDialog({
  open,
  tenantId,
  existing,
  onClose,
  onDone,
}: {
  open: boolean;
  tenantId: string;
  existing?: ApiKeyRow;
  onClose: () => void;
  onDone: (created: ApiKeyCreated) => void | Promise<void>;
}) {
  const [name, setName] = useState(existing?.name ?? '');
  const [kind, setKind] = useState<ApiKeyKind>(existing?.kind ?? 'publishable');
  const [origins, setOrigins] = useState(existing?.allowedOrigins.join('\n') ?? '');
  const [rate, setRate] = useState(String(existing?.rateLimitPerMin ?? ''));
  const [cap, setCap] = useState(String(existing?.dailyMessageCap ?? ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const createKey = useCreateApiKey(tenantId);
  const updateKey = useUpdateApiKey(tenantId);
  const editing = !!existing;
  const isPublishable = kind === 'publishable';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const limits = {
        ...(rate ? { rateLimitPerMin: Number(rate) } : {}),
        ...(cap ? { dailyMessageCap: Number(cap) } : {}),
      };
      if (existing) {
        await updateKey.mutateAsync({ keyId: existing.id, body: { name: name.trim(), ...(existing.kind === 'publishable' ? { allowedOrigins: parseOrigins(origins) } : {}), ...limits } });
        await onDone({ ...existing, apiKey: '' } as ApiKeyCreated);
      } else {
        const created = await createKey.mutateAsync({ name: name.trim() || 'Website chat', kind, allowedOrigins: isPublishable ? parseOrigins(origins) : [], ...limits });
        await onDone(created);
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit key' : 'New API key'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={submit as unknown as () => void}>
            {editing ? 'Save changes' : 'Create key'}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" hint="For your reference, e.g. “Main website”.">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="Main website" />
        </Field>

        {!editing ? (
          <fieldset>
            <legend className="mb-1.5 text-[14px] font-medium">Type</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(['publishable', 'secret'] as const).map((k) => (
                <label
                  key={k}
                  className={cn(
                    'cursor-pointer rounded-lg border p-3 transition-colors',
                    kind === k ? 'border-ink bg-surface-2' : 'border-border hover:border-border-strong',
                  )}
                >
                  <input type="radio" name="kind" className="sr-only" checked={kind === k} onChange={() => setKind(k)} />
                  <span className="block text-[14.5px] font-medium">{k === 'publishable' ? 'Publishable' : 'Secret'}</span>
                  <span className="mt-0.5 block text-[13.5px] leading-snug text-muted">
                    {k === 'publishable' ? 'For the website widget. Safe to appear in page source; only works from the origins you list.' : 'For your own backend calling the API. Never use in a browser.'}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        {isPublishable ? (
          <Field
            label="Allowed origins"
            hint="One per line. Use https://example.com, or https://*.webflow.io to cover every subdomain. Include your staging site and www variants."
          >
            <Textarea value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder={'https://www.example.com\nhttps://example.webflow.io'} className="min-h-24 font-mono text-[14px]" />
          </Field>
        ) : null}

        <div className="grid grid-cols-2 gap-4">
          <Field label="Requests per minute" hint={`Default ${DEFAULTS[kind].rate}`}>
            <Input type="number" min={1} value={rate} onChange={(e) => setRate(e.target.value)} placeholder={String(DEFAULTS[kind].rate)} />
          </Field>
          <Field label="Messages per day" hint={`Default ${fmtNum(DEFAULTS[kind].cap)}. Caps your AI cost.`}>
            <Input type="number" min={1} value={cap} onChange={(e) => setCap(e.target.value)} placeholder={String(DEFAULTS[kind].cap)} />
          </Field>
        </div>
        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}

function RevokeDialog({ tenantId, keyRow, onClose, onDone }: { tenantId: string; keyRow: ApiKeyRow | null; onClose: () => void; onDone: () => void | Promise<void> }) {
  const revokeKey = useRevokeApiKey(tenantId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal
      open={!!keyRow}
      onClose={onClose}
      title="Revoke this key?"
      description={keyRow ? `${keyRow.name} (${keyRow.prefix}…)` : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              if (!keyRow) return;
              setBusy(true);
              setError(null);
              try {
                await revokeKey.mutateAsync(keyRow.id);
                await onDone();
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            Revoke key
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[14.5px] text-fg-2">
          {keyRow?.kind === 'publishable'
            ? 'Any website using this key will stop showing the chat widget immediately. This cannot be undone.'
            : 'Any server using this key will start getting 401 errors immediately. This cannot be undone.'}
        </p>
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}
