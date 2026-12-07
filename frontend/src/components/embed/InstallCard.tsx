'use client';

import { ExternalLink, KeyRound } from 'lucide-react';
import { useState } from 'react';
import { Button, CopyButton, EmptyState, ErrorNote, Notice, Section, Select, Skeleton, cn } from '@/components/ui';
import { useApiKeys, useEmbedInfo } from '@/queries/embed';

type Tab = 'html' | 'webflow' | 'wordpress' | 'api';

const TABS: { id: Tab; label: string }[] = [
  { id: 'html', label: 'Any website' },
  { id: 'webflow', label: 'Webflow' },
  { id: 'wordpress', label: 'WordPress' },
  { id: 'api', label: 'API (server)' },
];

function Code({ children }: { children: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 p-4 pr-24 font-mono text-[14px] leading-relaxed whitespace-pre">{children}</pre>
      <div className="absolute top-2.5 right-2.5">
        <CopyButton value={children} />
      </div>
    </div>
  );
}

const Steps = ({ items }: { items: React.ReactNode[] }) => (
  <ol className="list-decimal space-y-1 pl-5 text-[14.5px] text-fg-2 marker:text-muted">
    {items.map((s, i) => (
      <li key={i}>{s}</li>
    ))}
  </ol>
);

export function InstallCard({ tenantId }: { tenantId: string }) {
  const { data: keys, error } = useApiKeys(tenantId);
  const { data: info } = useEmbedInfo(tenantId);
  const [tab, setTab] = useState<Tab>('html');
  const [keyId, setKeyId] = useState<string>('');

  const publishable = (keys ?? []).filter((k) => k.kind === 'publishable' && k.publishableKey);
  const key = publishable.find((k) => k.id === keyId) ?? publishable[0];
  const snippet = key && info ? `<script src="${info.scriptUrl}" data-key="${key.publishableKey}" async></script>` : '';
  const isLocal = info ? /^https?:\/\/(localhost|127\.0\.0\.1)/.test(info.baseUrl) : false;

  return (
    <Section title="Install" description="One line of code. It loads after the page has finished, never blocks rendering, and is isolated from the site's own styles.">
      {error ? (
        <ErrorNote error={error} />
      ) : !keys || !info ? (
        <Skeleton className="h-32" />
      ) : !key ? (
        <EmptyState
          icon={<KeyRound className="size-5" />}
          title="Create a publishable key first"
          description="The embed code needs a key that lists the websites allowed to use it."
          action={
            <a href="#keys">
              <Button variant="primary">Go to API keys</Button>
            </a>
          }
        />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-1 gap-6 border-b border-border" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    '-mb-px border-b-2 pb-2.5 text-[14.5px] font-medium transition-colors',
                    tab === t.id ? 'border-ink text-fg' : 'border-transparent text-muted hover:text-fg',
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {publishable.length > 1 && tab !== 'api' ? (
              <Select value={key.id} onChange={(e) => setKeyId(e.target.value)} className="h-8 w-auto text-[14px]" aria-label="Key">
                {publishable.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>

          {tab === 'html' ? (
            <>
              <p className="text-[14.5px] text-fg-2">
                Paste this just before the closing <code className="font-mono">&lt;/body&gt;</code> tag on every page that should show the chat.
              </p>
              <Code>{snippet}</Code>
              <Notice tone="accent">
                <p className="mb-1 font-semibold">Something already in that corner?</p>
                <p>
                  Set the side in the <span className="font-medium">Appearance</span> card below (Position). To lift the chat higher, add these to the script tag:{' '}
                  <code className="font-mono">data-offset-y=&quot;90&quot;</code>, <code className="font-mono">data-offset-x=&quot;24&quot;</code> or{' '}
                  <code className="font-mono">data-position=&quot;left&quot;</code> (pixels away from the corner; the chat window moves with the button). From the page&apos;s own code, call{' '}
                  <code className="font-mono">SupportAssistant.setOffset(0, 80)</code> at any time, for example while a cookie bar is showing.
                </p>
              </Notice>
            </>
          ) : null}

          {tab === 'webflow' ? (
            <>
              <Steps
                items={[
                  <>Open your project and go to <b>Site settings → Custom code</b>.</>,
                  <>Paste the snippet into <b>Footer code</b> (before &lt;/body&gt; tag).</>,
                  <>Click <b>Save</b>, then <b>Publish</b> the site.</>,
                  <>Add your published domains <i>and</i> the <code className="font-mono">*.webflow.io</code> staging address to this key&apos;s allowed origins.</>,
                ]}
              />
              <Code>{snippet}</Code>
            </>
          ) : null}

          {tab === 'wordpress' ? (
            <>
              <Steps
                items={[
                  <>Install a header/footer plugin such as <b>WPCode</b> or <b>Insert Headers and Footers</b>.</>,
                  <>Open its settings and paste the snippet into the <b>Footer</b> section.</>,
                  <>Save, then clear your caching plugin&apos;s cache.</>,
                  <>If you use WP Rocket or Cloudflare Rocket Loader, exclude <code className="font-mono">widget.js</code> from delay or minify so it loads untouched.</>,
                ]}
              />
              <Code>{snippet}</Code>
            </>
          ) : null}

          {tab === 'api' ? (
            <>
              <p className="text-[14.5px] text-fg-2">
                For your own backend, mobile app or integrations. Use a <b>secret</b> key from a server, never from a browser.
              </p>
              <Code>{`curl ${info.baseUrl}/v1/chat \\
  -H "x-api-key: sk_live_…" \\
  -H "content-type: application/json" \\
  -d '{"message": "How do I reset my password?", "user_id": "customer-123"}'`}</Code>
              <p className="text-[14px] text-muted">
                The response contains <code className="font-mono">reply</code>, <code className="font-mono">citations</code>, <code className="font-mono">escalated</code> and a <code className="font-mono">conversation_id</code>. Send that id back with the next message to continue the conversation.
              </p>
            </>
          ) : null}

          {tab !== 'api' && isLocal ? (
            <Notice tone="accent" className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Try it locally: add <code className="font-mono">{info.baseUrl}</code> to this key&apos;s allowed origins, then open the test page.
              </span>
              <a href={`${info.baseUrl}/demo.html?key=${key.publishableKey}`} target="_blank" rel="noreferrer">
                <Button size="sm" icon={<ExternalLink className="size-3.5" />}>
                  Open test page
                </Button>
              </a>
            </Notice>
          ) : null}
        </div>
      )}
    </Section>
  );
}
