import { APP_NAME } from '@/components/AppShell';

/** The centred card used by every signed-out page. */
export function AuthFrame({ title, description, children, footer }: { title: string; description?: string; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col justify-center px-6">
      <div className="mx-auto w-full max-w-sm">
        <p className="mb-10 text-[15px] font-semibold tracking-[-0.01em]">{APP_NAME}</p>
        <h1 className="text-[28px] leading-9 font-semibold tracking-[-0.025em]">{title}</h1>
        {description ? <p className="mt-2 text-[15px] leading-snug text-muted">{description}</p> : null}
        <div className="mt-8">{children}</div>
        {footer ? <div className="mt-8 text-[14px] leading-relaxed text-muted">{footer}</div> : null}
      </div>
    </div>
  );
}
