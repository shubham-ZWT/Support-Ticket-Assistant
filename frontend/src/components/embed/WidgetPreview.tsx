'use client';

import { ArrowUp, RotateCcw, X } from 'lucide-react';
import { launcherIconFor } from '@/components/embed/launcherIcons';
import { useEffect, useState } from 'react';
import type { WidgetConfig } from '@/lib/types';

/** Black or white, whichever reads better on the brand colour. Mirrors the real widget. */
export function onColor(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#fff';
  const n = parseInt(hex.slice(1), 16);
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l > 0.4 ? '#111' : '#fff';
}

const LIGHT = { bg: '#ffffff', fg: '#16161a', muted: '#6b6b73', line: '#e6e6e2', soft: '#f4f4f2' };
const DARK = { bg: '#17171a', fg: '#f2f2f0', muted: '#9a9aa3', line: '#2a2a30', soft: '#222226' };

/**
 * A static picture of the widget that follows the form as you type. It mirrors the real widget's layout
 * and colours (widget/panel.ts) but is not the widget itself, so tiny pixel differences are possible.
 */
export function WidgetPreview({ config }: { config: WidgetConfig }) {
  const [osDark, setOsDark] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setOsDark(mq.matches);
    const on = (e: MediaQueryListEvent) => setOsDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const dark = config.theme === 'dark' || (config.theme === 'auto' && osDark);
  const c = dark ? DARK : LIGHT;
  const pri = /^#[0-9a-f]{6}$/i.test(config.primaryColor) ? config.primaryColor : '#0b7a68';
  const onPri = onColor(pri);
  const LauncherIcon = launcherIconFor(config.launcherIcon);
  const side = config.position === 'left' ? 'left-4' : 'right-4';

  return (
    <div className="relative h-[560px] overflow-hidden rounded-xl border border-border bg-surface-2" aria-label="Widget preview">
      {/* Faux host page */}
      <div className="space-y-3 p-5 opacity-70" aria-hidden>
        <div className="h-3 w-24 rounded bg-border-strong/60" />
        <div className="h-24 rounded-lg bg-border/80" />
        <div className="h-2.5 w-4/5 rounded bg-border-strong/50" />
        <div className="h-2.5 w-3/5 rounded bg-border-strong/50" />
        <div className="h-2.5 w-2/3 rounded bg-border-strong/50" />
      </div>

      <div
        className={`absolute bottom-[76px] ${side} flex h-[400px] w-[min(300px,calc(100%-32px))] flex-col overflow-hidden rounded-2xl border shadow-pop`}
        style={{ background: c.bg, color: c.fg, borderColor: c.line }}
      >
        <div className="flex items-center gap-2.5 py-3 pr-2 pl-4" style={{ background: pri, color: onPri }}>
          {config.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={config.logoUrl} alt="" className="size-9 shrink-0 rounded-lg bg-white object-contain p-[3px]" />
          ) : null}
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] leading-tight font-semibold tracking-[-0.01em]">{config.title || 'Support'}</p>
            {config.subtitle ? <p className="truncate text-[13px] leading-tight opacity-80">{config.subtitle}</p> : null}
          </div>
          <RotateCcw className="size-4 opacity-80" aria-hidden />
          <X className="mr-1 size-4 opacity-80" aria-hidden />
        </div>

        <div className="flex flex-1 flex-col gap-2.5 overflow-hidden px-3 pt-4">
          <div className="max-w-[88%] self-start rounded-2xl rounded-bl-sm px-3 py-2 text-[14px] leading-snug" style={{ background: c.soft }}>
            {config.greeting || 'Hi! How can I help you today?'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {config.suggestedQuestions.filter(Boolean).slice(0, 4).map((q) => (
              <span key={q} className="rounded-[10px] border px-2.5 py-1 text-[13.5px]" style={{ borderColor: c.line }}>
                {q}
              </span>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 border-t p-2.5" style={{ borderColor: c.line }}>
          <div className="flex-1 truncate rounded-xl border px-3 py-2 text-[14px]" style={{ borderColor: c.line, color: c.muted }}>
            {config.placeholder || 'Type your question…'}
          </div>
          <div className="flex size-9 items-center justify-center rounded-xl opacity-40" style={{ background: pri, color: onPri }}>
            <ArrowUp className="size-4" aria-hidden />
          </div>
        </div>
        {config.showBranding ? (
          <p className="pb-2 text-center text-[12.5px]" style={{ color: c.muted }}>
            Powered by Support Assistant
          </p>
        ) : null}
      </div>

      <div
        className={`absolute bottom-4 ${side} flex h-14 max-w-[calc(100%-32px)] items-center justify-center gap-2.5 rounded-full shadow-pop ${config.launcherLabel ? 'pr-5 pl-4' : 'w-14'}`}
        style={{ background: pri, color: onPri }}
        aria-hidden
      >
        <LauncherIcon className="size-6 shrink-0" />
        {config.launcherLabel ? <span className="truncate text-[15px] font-semibold">{config.launcherLabel}</span> : null}
      </div>
    </div>
  );
}
