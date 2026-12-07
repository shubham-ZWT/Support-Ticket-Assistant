'use client';

import { Save, Trash2 } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LlmKeyCard } from '@/components/settings/LlmKeyCard';
import { Badge, Button, ErrorNote, Field, Input, Modal, Notice, Section, Skeleton, Textarea } from '@/components/ui';
import { timeAgo } from '@/lib/format';
import { useMe } from '@/lib/me';
import type { TenantConfig } from '@/lib/types';
import { useConfigVersions, useDeleteTenant, useSaveConfig, useSetTenantStatus, useTenant } from '@/queries/tenants';

export default function SettingsPage() {
  const { id } = useParams<{ id: string }>();
  const { isSuper } = useMe();
  return (
    <div className="divide-y divide-border">
      <ConfigForm tenantId={id} />
      <LlmKeyCard tenantId={id} />
      <History tenantId={id} />
      {/* Suspending and deleting are the platform operator's call, not the tenant's. */}
      {isSuper ? <WorkspaceStatus tenantId={id} /> : null}
      {isSuper ? <DangerZone tenantId={id} /> : null}
    </div>
  );
}

function ConfigForm({ tenantId }: { tenantId: string }) {
  const { data } = useTenant(tenantId);
  const saveConfig = useSaveConfig(tenantId);
  const [form, setForm] = useState<Omit<TenantConfig, 'id' | 'tenantId' | 'version' | 'createdAt' | 'alwaysEscalate' | 'escalationEmails'> & { topics: string; emails: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const busy = saveConfig.isPending;
  const error = saveConfig.error;

  useEffect(() => {
    if (data?.config && !form) {
      const c = data.config;
      setForm({ tone: c.tone, instructions: c.instructions, businessDescription: c.businessDescription ?? '', language: c.language, topics: c.alwaysEscalate.join(', '), emails: c.escalationEmails.join(', '), coverageThreshold: c.coverageThreshold, confidenceThreshold: c.confidenceThreshold, fallbackMessage: c.fallbackMessage });
    }
  }, [data, form]);

  if (!data?.config || !form) return <Skeleton className="h-96" />;
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setSaved(false);
    setForm({ ...form, [k]: v });
  };

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const { topics, emails, ...rest } = form;
    saveConfig.mutate(
      { ...rest, alwaysEscalate: topics.split(/[,\n]/).map((t) => t.trim()).filter(Boolean), escalationEmails: emails.split(/[,;\s]+/).map((t) => t.trim()).filter(Boolean) },
      { onSuccess: () => setSaved(true) },
    );
  }

  return (
    <Section title="Assistant behaviour" description="Saving creates a new config version. Every answer records the version it used.">
      <form onSubmit={save} className="max-w-2xl space-y-9">
        <div className="space-y-5">
          <h3 className="mb-4 text-[15px] font-semibold">Voice and rules</h3>
          <Field label="What the business does" hint="One or two sentences. Helps the assistant tell what is on topic, so questions about news, events or people are not declined as unrelated.">
            <Textarea value={form.businessDescription} onChange={(e) => set('businessDescription', e.target.value)} className="min-h-20" />
          </Field>
          <Field label="Tone of voice">
            <Input value={form.tone} onChange={(e) => set('tone', e.target.value)} />
          </Field>
          <Field label="Instructions" hint="Business rules in plain words. They shape tone and add rules but can never override grounding or safety.">
            <Textarea value={form.instructions} onChange={(e) => set('instructions', e.target.value)} className="min-h-28" />
          </Field>
          <div className="grid gap-5 sm:grid-cols-3">
            <Field label="Language">
              <Input value={form.language} onChange={(e) => set('language', e.target.value)} />
            </Field>
            <Field label="Always escalate" hint="Comma-separated. Added to the built-in safety topics." className="sm:col-span-2">
              <Input value={form.topics} onChange={(e) => set('topics', e.target.value)} placeholder="chargeback, refund over $100" />
            </Field>
          </div>
        </div>

        <div className="space-y-5 border-t border-border pt-8">
          <h3 className="mb-4 text-[15px] font-semibold">Hand-off to a person</h3>
          <Field label="Hand-off emails" hint="Who at this client gets the email (summary, transcript and the visitor's address) when a chat is handed to a person. Comma-separated. Without one, hand-offs are recorded as failed.">
            <Input value={form.emails} onChange={(e) => set('emails', e.target.value)} placeholder="support@client.com, owner@client.com" />
          </Field>
          <Field label="Fallback message" hint="What the customer sees when a question is handed to a person.">
            <Textarea value={form.fallbackMessage} onChange={(e) => set('fallbackMessage', e.target.value)} className="min-h-20" />
          </Field>
        </div>

        <div className="space-y-5 border-t border-border pt-8">
          <h3 className="mb-4 text-[15px] font-semibold">Answer thresholds</h3>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Coverage threshold" hint="Minimum search similarity to attempt an answer. Scales differ between embedding models: calibrate with the eval tool.">
              <Input type="number" min={0} max={1} step={0.01} value={form.coverageThreshold} onChange={(e) => set('coverageThreshold', Number(e.target.value))} />
            </Field>
            <Field label="Confidence threshold" hint="Answers the model is less sure about go to a human.">
              <Input type="number" min={0} max={1} step={0.01} value={form.confidenceThreshold} onChange={(e) => set('confidenceThreshold', Number(e.target.value))} />
            </Field>
          </div>
        </div>

        <ErrorNote error={error} />
        <div className="flex items-center gap-4 border-t border-border pt-6">
          <Button type="submit" variant="primary" icon={<Save className="size-4" />} loading={busy}>
            Save changes
          </Button>
          {saved ? <span className="text-[14.5px] text-ok">Saved as a new version</span> : null}
        </div>
      </form>
    </Section>
  );
}

function History({ tenantId }: { tenantId: string }) {
  const { data } = useConfigVersions(tenantId);
  return (
    <Section title="Config history" description="Every save is kept, so any answer can be traced to the settings it used.">
      {!data ? (
        <Skeleton className="h-16" />
      ) : (
        <ul className="max-h-72 divide-y divide-border overflow-y-auto border-t border-border">
          {data.map((c) => (
            <li key={c.id} className="flex items-center gap-4 py-3">
              <Badge tone="neutral" className="w-12 justify-center font-mono">
                v{c.version}
              </Badge>
              <span className="min-w-0 flex-1 truncate text-[14.5px] text-fg-2" title={c.tone}>
                {c.tone}
              </span>
              <span className="text-[14px] text-muted tabular">{timeAgo(c.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function DangerZone({ tenantId }: { tenantId: string }) {
  const router = useRouter();
  const { data } = useTenant(tenantId);
  const del = useDeleteTenant(tenantId);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const busy = del.isPending;
  const error = del.error;

  const slug = data?.tenant.slug ?? '';
  const matches = !!slug && typed.trim() === slug;

  function close() {
    if (busy) return;
    setOpen(false);
    setTyped('');
    del.reset();
  }

  function remove() {
    if (!matches) return;
    // The hook drops every cached request for this tenant, so nothing stale is shown after we leave.
    del.mutate(slug, { onSuccess: () => router.push('/') });
  }

  return (
    <>
      <Section title="Delete tenant" description="Permanently remove this client and everything stored for it.">
        <div className="flex flex-wrap items-center justify-between gap-4 border border-danger/50 px-5 py-4">
          <p className="max-w-lg text-[14.5px] leading-snug text-fg-2">
            Deletes the knowledge base, every conversation, API keys and settings. The website widget stops working immediately. This cannot be undone.
          </p>
          <Button variant="secondary" className="border-danger/60 text-danger hover:bg-danger-soft" icon={<Trash2 className="size-4" />} disabled={!data} onClick={() => setOpen(true)}>
            Delete tenant
          </Button>
        </div>
      </Section>

      <Modal
        open={open}
        onClose={close}
        title={`Delete ${data?.tenant.name ?? 'tenant'}?`}
        description="This cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" icon={<Trash2 className="size-4" />} loading={busy} disabled={!matches} onClick={remove}>
              Delete everything
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Notice tone="warn">
            <p className="mb-1 font-medium">All of this is deleted immediately:</p>
            <ul className="list-disc space-y-0.5 pl-4">
              <li>the knowledge base: documents, chunks and ingestion jobs</li>
              <li>every conversation and message, including held-back drafts</li>
              <li>API keys (the website widget stops working at once) and settings history</li>
              <li>queued hand-off emails and logged knowledge gaps</li>
            </ul>
          </Notice>
          <Field label={`Type "${slug}" to confirm`}>
            <Input
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && matches && !busy && void remove()}
              placeholder={slug}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <ErrorNote error={error} />
        </div>
      </Modal>
    </>
  );
}

/** Suspend a tenant without deleting anything: its people are signed out and its widget stops answering. */
function WorkspaceStatus({ tenantId }: { tenantId: string }) {
  const { data } = useTenant(tenantId);
  const setStatus = useSetTenantStatus(tenantId);
  const suspended = data?.tenant.status === 'suspended';
  return (
    <Section title="Workspace status" description="Pause this client without deleting anything.">
      <div className="flex flex-wrap items-center justify-between gap-4 border border-border px-5 py-4">
        <p className="max-w-lg text-[14.5px] leading-snug text-fg-2">
          {suspended
            ? 'This tenant is suspended: its team cannot sign in and the website widget is not answering. Everything is kept.'
            : "Suspending signs this tenant's team out at once and stops the website widget. Everything is kept and you can reactivate it any time."}
        </p>
        <div className="flex items-center gap-3">
          {data ? <Badge tone={suspended ? 'warn' : 'ok'}>{data.tenant.status}</Badge> : null}
          <Button loading={setStatus.isPending} disabled={!data} onClick={() => setStatus.mutate(suspended ? 'active' : 'suspended')}>
            {suspended ? 'Reactivate' : 'Suspend'}
          </Button>
        </div>
      </div>
      <ErrorNote error={setStatus.error} className="mt-3" />
    </Section>
  );
}
