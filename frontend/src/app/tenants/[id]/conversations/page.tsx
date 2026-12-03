'use client';

import { Inbox, Mail, RefreshCw, Send, UserCog } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ACTION_META } from '@/components/chat/Inspector';
import { Badge, Button, CardHeader, EmptyState, ErrorNote, Input, Notice, Skeleton, Tabs, cn, type Tone } from '@/components/ui';
import { useMe } from '@/lib/me';
import { useConversation, useConversations, useReplyToConversation, useResendHandoff, useSetConversationStatus } from '@/queries/conversations';
import { useUiStore } from '@/stores/ui.store';
import { fmtMicros, fmtTokens, reasonLabel, timeAgo } from '@/lib/format';
import type { ChatAction, ConversationStatus, Handoff } from '@/lib/types';

const FILTERS: { value: ConversationStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'escalated', label: 'Needs a human' },
  { value: 'active', label: 'Active' },
  { value: 'closed', label: 'Closed' },
];
/** Agents only work conversations that need a person, so they get two views, not four. */
const AGENT_FILTERS: { value: ConversationStatus | 'all'; label: string }[] = [
  { value: 'escalated', label: 'Needs a human' },
  { value: 'closed', label: 'Closed' },
];
const STATUS_TONE: Record<ConversationStatus, Tone> = { active: 'ok', escalated: 'warn', closed: 'neutral' };

/** What happened to the email that tells the client's team about a hand-off. */
function handoffEmailBadge(h: Handoff | null, contactEmail: string | null) {
  if (!h?.notifyStatus) return null;
  if (h.notifyStatus === 'pending' && !contactEmail) return <Badge tone="warn">Waiting for visitor email</Badge>;
  return h.notifyStatus === 'sent' ? <Badge tone="ok">Emailed to client</Badge> : h.notifyStatus === 'failed' ? <Badge tone="danger">Email failed</Badge> : <Badge tone="warn">Email pending</Badge>;
}

export default function ConversationsPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useMe();
  const isAgent = user?.role === 'agent';
  const [filter, setFilter] = useState<ConversationStatus | 'all'>(isAgent ? 'escalated' : 'all');
  const selected = useUiStore((s) => s.selectedConversation);
  const setSelected = useUiStore((s) => s.selectConversation);
  const { data, error, isLoading } = useConversations(id, filter === 'all' ? undefined : filter);

  return (
    <div className="grid border border-border lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="border-b border-border lg:border-r lg:border-b-0">
        <div className="px-5 pt-4">
          <Tabs label="Conversation status" value={filter} onChange={setFilter} options={isAgent ? AGENT_FILTERS : FILTERS} />
        </div>
        {error ? (
          <div className="p-5">
            <ErrorNote error={error} />
          </div>
        ) : isLoading ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        ) : data && data.length > 0 ? (
          <ul className="max-h-[calc(100vh-22rem)] min-h-[20rem] divide-y divide-border overflow-y-auto">
            {data.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => setSelected(c.id)}
                  className={cn('block w-full border-l-2 px-5 py-3.5 text-left transition-colors hover:bg-surface-2/60', selected === c.id ? 'border-ink bg-surface-2' : 'border-transparent')}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[13.5px]">{c.id.slice(0, 8)}</span>
                    <span className="flex flex-wrap items-center justify-end gap-1.5">
                      {isAgent ? null : handoffEmailBadge(c.handoff, c.contactEmail)}
                      <Badge tone={STATUS_TONE[c.status]}>{c.status}</Badge>
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[14px] leading-snug text-fg-2">{c.handoff?.summary || c.summary || `${c.messages} messages`}</p>
                  <p className="mt-1 text-[13px] text-muted">
                    {c.messages} msgs · {c.contactEmail ?? c.externalUserId ?? 'anonymous'} · {timeAgo(c.updatedAt)}
                    {c.usage ? ` · ${fmtTokens(c.usage.inputTokens + c.usage.outputTokens)} tokens${c.usage.costMicros != null ? ` · ${fmtMicros(c.usage.costMicros)}` : ''}` : ''}
                    {c.handoff ? ` · ${reasonLabel(c.handoff.reason)}` : ''}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Inbox className="size-5" />} title="No conversations" description="Chat in the playground and the conversation shows up here." />
        )}
      </div>

      <div className="min-w-0">{selected ? <Detail tenantId={id} convId={selected} /> : <EmptyState title="Select a conversation" description="You will see the full thread, the hand-off note and any held-back drafts." />}</div>
    </div>
  );
}

function Detail({ tenantId, convId }: { tenantId: string; convId: string }) {
  const { user } = useMe();
  const isAgent = user?.role === 'agent';
  const { data, error } = useConversation(tenantId, convId);
  const [reply, setReply] = useState('');
  const sendReply = useReplyToConversation(tenantId, convId);
  const setStatus = useSetConversationStatus(tenantId, convId);
  const resend = useResendHandoff(tenantId, convId);
  const busy = sendReply.isPending || setStatus.isPending || resend.isPending;
  const actionError = sendReply.error ?? setStatus.error ?? resend.error;

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Skeleton className="h-96" />;
  const { conversation: c, messages, notifications } = data;

  return (
    <div>
      <CardHeader
        title={<span className="font-mono">{c.id.slice(0, 8)}</span>}
        description={`${c.contactEmail ?? c.externalUserId ?? 'anonymous'} · ${messages.length} messages${data.usage ? ` · ${fmtTokens(data.usage.inputTokens + data.usage.outputTokens)} tokens${data.usage.costMicros != null ? ` · ${fmtMicros(data.usage.costMicros)}` : ''}` : ''}`}
        action={
          <>
            <Badge tone={STATUS_TONE[c.status]}>{c.status}</Badge>
            {c.status === 'escalated' ? (
              <Button size="sm" loading={busy} onClick={() => setStatus.mutate('active')}>
                Hand back to assistant
              </Button>
            ) : null}
            {c.status !== 'closed' ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStatus.mutate('closed')}>
                Close
              </Button>
            ) : null}
          </>
        }
      />

      {c.handoff ? (
        <div className="border-b border-border p-4">
          <Notice tone="warn">
            <p className="mb-0.5 font-medium">Hand-off · {reasonLabel(c.handoff.reason)}</p>
            <p className="leading-relaxed">{c.handoff.summary || 'No summary available.'}</p>
          </Notice>
          <div className="mt-3 space-y-2 text-xs">
            <p className="flex flex-wrap items-center gap-2">
              <Mail className="size-3.5 text-muted" />
              <span className="text-muted">Visitor:</span>
              <span className="font-medium">{c.contactEmail ? `${c.contactName ? c.contactName + ' · ' : ''}${c.contactEmail}` : 'no email left yet'}</span>
              {isAgent ? null : handoffEmailBadge(c.handoff, c.contactEmail)}
              {isAgent ? null : <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} disabled={busy} onClick={() => resend.mutate()}>
                Resend email
              </Button>}
            </p>
            {!isAgent && c.handoff.notifyStatus === 'failed' && c.handoff.notifyError ? <p className="text-danger">Could not email the client: {c.handoff.notifyError}</p> : null}
            {notifications.length ? (
              <ul className="space-y-0.5 text-muted">
                {notifications.map((n) => (
                  <li key={n.id}>
                    {n.kind} · {n.status}
                    {n.attempts > 1 ? ` (${n.attempts} attempts)` : ''} · {timeAgo(n.sentAt ?? n.createdAt)}
                    {n.status !== 'sent' && n.lastError ? ` · ${n.lastError}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="max-h-[calc(100vh-30rem)] min-h-[16rem] space-y-4 overflow-y-auto p-5">
        {messages.map((m) => {
          const action = m.guardrail?.action as ChatAction | undefined;
          const draft = m.guardrail?.escalation?.draft;
          return (
            <div key={m.id} className={cn('flex flex-col gap-1', m.role === 'user' ? 'items-end' : 'items-start')}>
              <div className="flex items-center gap-2 text-[12.5px] text-muted">
                {m.role === 'agent' ? <Badge tone="accent"><UserCog className="size-3" /> Agent</Badge> : m.role === 'assistant' && action && ACTION_META[action] ? <Badge tone={ACTION_META[action].tone}>{ACTION_META[action].label}</Badge> : <span>{m.role === 'user' ? 'Customer' : 'Assistant'}</span>}
                <span>{timeAgo(m.createdAt)}</span>
              </div>
              <div className={cn('max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap', m.role === 'user' ? 'rounded-br-md bg-ink text-ink-fg' : m.role === 'agent' ? 'rounded-bl-md border border-accent/30 bg-accent-soft' : 'rounded-bl-md border border-border bg-surface')}>{m.content}</div>
              {draft ? (
                <div className="max-w-[85%] rounded-md border border-dashed border-border p-2.5 text-xs">
                  <p className="mb-1 font-medium text-muted">Held-back draft (agent only)</p>
                  <p className="leading-relaxed whitespace-pre-wrap">{draft}</p>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {c.status !== 'closed' ? (
        <div className="border-t border-border p-3">
          <ErrorNote error={actionError} className="mb-2" />
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const content = reply.trim();
              if (content) sendReply.mutate(content, { onSuccess: () => setReply('') });
            }}
          >
            <Input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply as a human agent…" />
            <Button type="submit" variant="primary" icon={<Send className="size-4" />} disabled={!reply.trim() || busy}>
              Reply
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
