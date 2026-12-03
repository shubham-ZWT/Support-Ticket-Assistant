'use client';

import { cn } from '../ui';

const dayLabel = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * One bar per day. Each bar's whole column takes hover and keyboard focus, so a tooltip is easy to reach even for days
 * with a tiny value. `format` turns a value into the text shown in the tooltip and read out by screen readers.
 */
export function BarChart({ data, format, label, className }: { data: { day: string; value: number }[]; format: (v: number) => string; label: string; className?: string }) {
  const max = Math.max(...data.map((d) => d.value), 0);
  return (
    <div className={className}>
      <div className="flex h-36 items-end gap-1" role="list" aria-label={label}>
        {data.map((d) => (
          <div key={d.day} role="listitem" tabIndex={0} aria-label={`${dayLabel(d.day)}: ${format(d.value)}`} className="group relative flex h-full min-w-0 flex-1 items-end outline-offset-2">
            <span
              role="tooltip"
              className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 hidden -translate-x-1/2 bg-ink px-2.5 py-1.5 text-center text-[13px] leading-tight whitespace-nowrap text-ink-fg group-hover:block group-focus-visible:block"
            >
              <span className="block font-semibold tabular">{format(d.value)}</span>
              <span className="block opacity-75">{dayLabel(d.day)}</span>
            </span>
            <div
              className={cn('w-full bg-accent/70 transition-colors group-hover:bg-accent group-focus-visible:bg-accent', d.value === 0 && 'opacity-30')}
              style={{ height: d.value && max ? `${Math.max(4, (d.value / max) * 100)}%` : '2px' }}
            />
          </div>
        ))}
      </div>
      {data.length > 0 ? (
        <div className="mt-2 flex justify-between text-[13px] text-muted tabular">
          <span>{dayLabel(data[0]!.day)}</span>
          <span>{dayLabel(data[data.length - 1]!.day)}</span>
        </div>
      ) : null}
    </div>
  );
}
