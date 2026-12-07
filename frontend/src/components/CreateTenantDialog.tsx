'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useCreateTenant } from '@/queries/tenants';
import { slugify } from '@/lib/format';
import { Button, ErrorNote, Field, Input, Modal, Textarea } from './ui';

const DEFAULT_FALLBACK = "I couldn't find this in our help documentation, so I'm passing you to our team.";

export function CreateTenantDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [tone, setTone] = useState('Friendly, clear and concise. Plain language, no jargon.');
  const [instructions, setInstructions] = useState('');
  const [about, setAbout] = useState('');
  const [language, setLanguage] = useState('en');
  const [topics, setTopics] = useState('');
  const [emails, setEmails] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [coverage, setCoverage] = useState(0.35);
  const [confidence, setConfidence] = useState(0.7);
  const [fallback, setFallback] = useState(DEFAULT_FALLBACK);
  const create = useCreateTenant();
  const busy = create.isPending;
  const error = create.error;

  const valid = name.trim().length > 0 && slug.length >= 2 && tone.trim().length > 0;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    create.mutate(
      {
        name: name.trim(),
        slug,
        config: {
          tone: tone.trim(),
          instructions: instructions.trim(),
          businessDescription: about.trim(),
          language: language.trim() || 'en',
          alwaysEscalate: topics.split(/[,\n]/).map((t) => t.trim()).filter(Boolean),
          escalationEmails: emails.split(/[,;\s]+/).map((t) => t.trim()).filter(Boolean),
          coverageThreshold: coverage,
          confidenceThreshold: confidence,
          fallbackMessage: fallback.trim() || DEFAULT_FALLBACK,
        },
      },
      {
        onSuccess: (created) => {
          onClose();
          router.push(`/tenants/${created.tenant.id}/knowledge`);
        },
      },
    );
  }

  return (
    <Modal
      open={open}
      onClose={busy ? () => undefined : onClose}
      title="New tenant"
      description="One tenant per client. It gets its own knowledge base, tone and escalation rules."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="create-tenant" loading={busy} disabled={!valid}>
            Create tenant
          </Button>
        </>
      }
    >
      <form id="create-tenant" onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Client name">
            <Input
              autoFocus
              value={name}
              placeholder="Acme Shop"
              onChange={(e) => {
                setName(e.target.value);
                if (!slugTouched) setSlug(slugify(e.target.value));
              }}
            />
          </Field>
          <Field label="Slug" hint="Lowercase letters, numbers, hyphens">
            <Input
              value={slug}
              placeholder="acme-shop"
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(slugify(e.target.value));
              }}
            />
          </Field>
        </div>

        <Field label="What the business does" hint="One or two sentences. Helps the assistant tell what is on topic, e.g. that news and events posts count.">
          <Textarea value={about} onChange={(e) => setAbout(e.target.value)} placeholder="A web development agency. We publish articles, company news and event write-ups." />
        </Field>

        <Field label="Tone of voice" hint="How the assistant should sound">
          <Input value={tone} onChange={(e) => setTone(e.target.value)} />
        </Field>

        <Field label="Instructions" hint="Business rules in plain words. Optional. They shape tone and rules but cannot override grounding.">
          <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Never promise delivery dates. Refunds over $100 go to a human." />
        </Field>

        <div className="grid grid-cols-3 gap-4">
          <Field label="Language">
            <Input value={language} onChange={(e) => setLanguage(e.target.value)} />
          </Field>
          <Field label="Always escalate" hint="Comma-separated topics" className="col-span-2">
            <Input value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="chargeback, refund over $100" />
          </Field>
        </div>

        <Field label="Hand-off emails" hint="Who at the client is emailed when a chat is handed to a person. Comma-separated.">
          <Input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="support@client.com" />
        </Field>

        <button type="button" onClick={() => setShowAdvanced((v) => !v)} className="flex items-center gap-1 text-xs font-medium text-muted hover:text-fg">
          {showAdvanced ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          Advanced thresholds
        </button>
        {showAdvanced ? (
          <div className="space-y-4 rounded-md border border-border bg-surface-2/50 p-4">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Coverage threshold" hint="Min. search similarity to attempt an answer. Calibrate per embedding model.">
                <Input type="number" min={0} max={1} step={0.01} value={coverage} onChange={(e) => setCoverage(Number(e.target.value))} />
              </Field>
              <Field label="Confidence threshold" hint="Below this, the answer goes to a human.">
                <Input type="number" min={0} max={1} step={0.01} value={confidence} onChange={(e) => setConfidence(Number(e.target.value))} />
              </Field>
            </div>
            <Field label="Fallback message" hint="Shown to the customer when the question is handed to a person.">
              <Textarea value={fallback} onChange={(e) => setFallback(e.target.value)} className="min-h-16" />
            </Field>
          </div>
        ) : null}

        <ErrorNote error={error} />
      </form>
    </Modal>
  );
}
