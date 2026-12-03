'use client';

import clsx, { type ClassValue } from 'clsx';
import { Check, Copy, Loader2, X } from 'lucide-react';
import * as React from 'react';
import { twMerge } from 'tailwind-merge';

/** Joins class names and resolves conflicts (a later `w-32` overrides an earlier `w-full`). */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  loading?: boolean;
  icon?: React.ReactNode;
};

const BUTTON_VARIANTS = {
  primary: 'bg-ink text-ink-fg hover:opacity-85 border border-transparent',
  secondary: 'bg-surface text-fg border border-border-strong hover:bg-surface-2',
  ghost: 'text-fg-2 hover:text-fg hover:bg-surface-2 border border-transparent',
  danger: 'bg-danger text-ink-fg hover:opacity-90 border border-transparent',
} as const;

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-8 px-3 text-[14px]' : 'h-10 px-4 text-[14.5px]',
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

// ---------------------------------------------------------------------------
// Form controls
// ---------------------------------------------------------------------------

const CONTROL =
  'w-full rounded-lg border border-border-strong bg-surface px-3 text-[14.5px] text-fg placeholder:text-muted/80 ' +
  'transition-colors hover:border-fg/40 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-60';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref,
) {
  return <input ref={ref} className={cn(CONTROL, 'h-10', className)} {...props} />;
});

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
  { className, ...props },
  ref,
) {
  return <textarea ref={ref} className={cn(CONTROL, 'min-h-24 py-2.5 leading-relaxed', className)} {...props} />;
});

export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(CONTROL, 'h-10 pr-8', className)} {...props} />;
}

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1.5 block text-[14px] font-medium text-fg">{label}</span>
      {children}
      {error ? (
        <span className="mt-1.5 block text-[13.5px] text-danger">{error}</span>
      ) : hint ? (
        <span className="mt-1.5 block text-[13.5px] leading-snug text-muted">{hint}</span>
      ) : null}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

/** A flat, hairline-bordered panel. Used for lists, tables and tools that need a clear edge. */
export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('rounded-xl border border-border bg-surface', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  description,
  action,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 border-b border-border px-5 py-4', className)}>
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
        {description ? <p className="mt-0.5 text-[14px] leading-snug text-muted">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

/** An open, unboxed block of the page: a heading, a short explanation, then the content, with no frame around it. */
export function Section({
  id,
  title,
  description,
  action,
  children,
  className,
}: {
  id?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={cn('scroll-mt-6 py-8 first:pt-0', className)}>
      <div className="mb-5 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.015em]">{title}</h2>
          {description ? <p className="mt-1 max-w-2xl text-[14.5px] leading-snug text-muted">{description}</p> : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

const BADGE_TONES = {
  neutral: 'bg-surface-2 text-fg-2',
  accent: 'bg-accent-soft text-accent',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
} as const;

export type Tone = keyof typeof BADGE_TONES;

export function Badge({ tone = 'neutral', className, children }: { tone?: Tone; className?: string; children: React.ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[13px] leading-5 font-medium whitespace-nowrap', BADGE_TONES[tone], className)}>
      {children}
    </span>
  );
}

/** Underline tabs for switching a list between views (status filters and the like). */
export function Tabs<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-6 border-b border-border">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            '-mb-px border-b-2 pb-2.5 text-[14.5px] font-medium whitespace-nowrap transition-colors',
            value === o.value ? 'border-ink text-fg' : 'border-transparent text-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('size-4 animate-spin text-muted', className)} aria-label="Loading" />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-surface-2', className)} />;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-start px-5 py-10">
      {icon ? <div className="mb-3 text-muted">{icon}</div> : null}
      <p className="text-[15px] font-medium">{title}</p>
      {description ? <p className="mt-1 max-w-md text-[14.5px] leading-relaxed text-muted">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function ErrorNote({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className={cn('rounded-none border-l-2 border-danger bg-danger-soft px-3.5 py-2.5 text-[14px] text-danger', className)}>
      {message}
    </div>
  );
}

export function Notice({ tone = 'warn', children, className }: { tone?: 'warn' | 'accent' | 'ok'; children: React.ReactNode; className?: string }) {
  const tones = {
    warn: 'border-warn bg-warn-soft text-fg',
    accent: 'border-accent bg-accent-soft text-fg',
    ok: 'border-ok bg-ok-soft text-fg',
  } as const;
  return <div className={cn('rounded-none border-l-2 px-3.5 py-2.5 text-[14px] leading-relaxed', tones[tone], className)}>{children}</div>;
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'md' | 'lg' | 'xl';
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 sm:p-10" role="dialog" aria-modal="true" aria-label={title}>
      <div className="fixed inset-0 bg-black/50" onClick={onClose} aria-hidden />
      <div
        className={cn(
          'fade-in relative w-full rounded-2xl border border-border bg-surface shadow-pop',
          size === 'md' && 'max-w-lg',
          size === 'lg' && 'max-w-2xl',
          size === 'xl' && 'max-w-4xl',
        )}
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
          <div className="min-w-0">
            <h2 className="text-[18px] font-semibold tracking-[-0.02em]">{title}</h2>
            {description ? <p className="mt-1 text-[14.5px] text-muted">{description}</p> : null}
          </div>
          <button onClick={onClose} className="-mr-1.5 rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg" aria-label="Close">
            <X className="size-[18px]" />
          </button>
        </div>
        <div className="px-6 pb-5">{children}</div>
        {footer ? <div className="flex justify-end gap-2 border-t border-border bg-surface-2/50 px-6 py-3.5">{footer}</div> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable (e.g. insecure origin): ignore */
        }
      }}
    >
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function PageHeader({
  title,
  description,
  action,
  eyebrow,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  eyebrow?: React.ReactNode;
}) {
  return (
    <div className="mb-8 flex items-end justify-between gap-6 border-b border-border pb-6">
      <div className="min-w-0">
        {eyebrow ? <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-muted">{eyebrow}</div> : null}
        <h1 className="text-[28px] leading-9 font-semibold tracking-[-0.025em]">{title}</h1>
        {description ? <p className="mt-1.5 max-w-2xl text-[15px] leading-snug text-muted">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/** A thin horizontal bar for a 0..1 value (similarity, confidence), with an optional threshold marker. */
export function Meter({ value, threshold, tone = 'accent' }: { value: number | null; threshold?: number; tone?: 'accent' | 'ok' | 'warn' | 'danger' }) {
  const v = Math.max(0, Math.min(1, value ?? 0));
  const colors = { accent: 'bg-accent', ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger' };
  return (
    <div className="relative h-1.5 w-full bg-surface-2" role="meter" aria-valuenow={v} aria-valuemin={0} aria-valuemax={1}>
      <div className={cn('h-full', colors[tone])} style={{ width: `${v * 100}%` }} />
      {threshold != null ? <div className="absolute -top-0.5 h-2.5 w-px bg-fg/60" style={{ left: `${Math.max(0, Math.min(1, threshold)) * 100}%` }} title={`threshold ${threshold}`} /> : null}
    </div>
  );
}
