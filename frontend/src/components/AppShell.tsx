'use client';

import { Building2, Check, ChevronsUpDown, KeyRound, LogOut, Menu, Plus, ScrollText, ShieldCheck, Wallet, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { homeFor, ROLE_LABEL, useMe } from '@/lib/me';
import { sectionsFor } from '@/lib/sections';
import type { Tenant } from '@/lib/types';
import { useTenants } from '@/queries/tenants';
import { useLogout } from '@/queries/session';
import { useUiStore } from '@/stores/ui.store';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { CreateTenantDialog } from './CreateTenantDialog';
import { PageGate } from './PageGate';
import { qk } from '@/lib/queryKeys';
import { Button, Notice, cn } from './ui';

export const APP_NAME = 'Support Assistant (Beta)';

/** Pages that work without a session: they get no sidebar and no guard. */
const PUBLIC_PATHS = ['/login', '/forgot-password', '/reset-password', '/accept-invite'];

/** The persistent frame: a left sidebar (tenant switcher + the tenant's sections) and the page beside it. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const drawer = useUiStore((s) => s.drawerOpen);
  const setDrawer = useUiStore((s) => s.setDrawer);

  // The drawer closes whenever the page changes.
  useEffect(() => setDrawer(false), [pathname, setDrawer]);

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return <main className="min-h-full">{children}</main>;

  return (
    <div className="min-h-full">
      {/* Narrow screens: a slim top bar opens the sidebar as a drawer. */}
      <div className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-bg px-4 md:hidden">
        <button onClick={() => setDrawer(true)} className="-ml-1 p-1.5 text-fg" aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <span className="text-[15px] font-semibold tracking-[-0.01em]">{APP_NAME}</span>
      </div>
      {drawer ? <div className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={() => setDrawer(false)} aria-hidden /> : null}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-border bg-sidebar transition-transform md:translate-x-0',
          drawer ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-label="Main"
      >
        <Sidebar onClose={() => setDrawer(false)} />
      </aside>

      <div className="md:pl-64">
        <main className="mx-auto w-full max-w-6xl px-5 py-10 md:px-10 md:py-12">
          <RoleGuard>
            <PageGate key={pathname}>{children}</PageGate>
          </RoleGuard>
        </main>
      </div>
    </div>
  );
}

/**
 * Keeps people inside what their role allows. The backend refuses anything else; this just means nobody lands on a
 * page that can only show an error, and a signed-out visitor goes to the sign-in page.
 */
function RoleGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, user } = useMe();

  const [, area, tenantId, section] = pathname.split('/');
  let redirect: string | null = null;
  if (status === 'anonymous') redirect = '/login';
  else if (user) {
    const home = homeFor(user);
    if (user.role !== 'super_admin') {
      const sectionOk = !section || sectionsFor(user.role).some((x) => x.slug === section);
      if (pathname === '/' || area !== 'tenants' || tenantId !== user.tenantId || !sectionOk) redirect = pathname === home ? null : home;
    } else if (area === 'tenants' && section && !sectionsFor('super_admin').some((x) => x.slug === section)) redirect = '/';
    else if (area === 'users' || area === 'audit' || area === 'spend' || area === 'tenants' || pathname === '/') redirect = null;
  }

  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);

  if (status === 'unavailable') return <ServerUnavailable />;
  if (status === 'unknown' || redirect) return <div className="min-h-[40vh]" aria-busy />;
  return <>{children}</>;
}

/** Shown instead of the page when the server cannot be reached. Nobody is signed out; we just retry until it answers. */
function ServerUnavailable() {
  const qc = useQueryClient();
  return (
    <div className="max-w-lg">
      <Notice tone="warn">
        <p className="mb-1 font-medium">Cannot reach the server</p>
        <p className="mb-3 leading-relaxed">You are still signed in. This usually means the backend is restarting. The page will load by itself as soon as it is back.</p>
        <Button size="sm" onClick={() => void qc.invalidateQueries({ queryKey: qk.session })}>
          Try again now
        </Button>
      </Notice>
    </div>
  );
}

function Sidebar({ onClose }: { onClose: () => void }) {
  const pathname = usePathname();
  const { id } = useParams<{ id?: string }>();
  const { user, tenant: myTenant, isSuper } = useMe();
  const section = pathname.split('/')[3];
  // Only the platform operator may list every tenant; everyone else is fixed to their own.
  const { data: tenants } = useTenants(isSuper);
  const current = isSuper ? tenants?.find((t) => t.id === id) : myTenant ?? undefined;
  const tenantId = isSuper ? id : user?.tenantId ?? undefined;

  return (
    <>
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-5">
        <Link href={user ? homeFor(user) : '/'} className="text-[15px] font-semibold tracking-[-0.01em]">
          {APP_NAME}
        </Link>
        <button onClick={onClose} className="p-1 text-muted md:hidden" aria-label="Close menu">
          <X className="size-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {isSuper ? (
          <>
            <NavLink href="/" active={pathname === '/'} icon={Building2}>
              All tenants
            </NavLink>
            <NavLink href="/users" active={pathname.startsWith('/users')} icon={ShieldCheck}>
              People
            </NavLink>
            <NavLink href="/spend" active={pathname.startsWith('/spend')} icon={Wallet}>
              Usage & budgets
            </NavLink>
            <NavLink href="/audit" active={pathname.startsWith('/audit')} icon={ScrollText}>
              Audit log
            </NavLink>
          </>
        ) : null}

        {tenantId ? (
          <>
            <p className="mt-7 mb-2 px-3 text-[12.5px] font-medium tracking-wide text-muted uppercase">{isSuper ? 'Tenant' : 'Workspace'}</p>
            {isSuper ? (
              <TenantSwitcher tenants={tenants} currentId={tenantId} currentName={current?.name} currentSlug={current?.slug} section={section} />
            ) : (
              <div className="border border-border bg-surface px-3 py-2">
                <span className="block truncate text-[14.5px] font-medium">{current?.name ?? 'Loading…'}</span>
                <span className="block truncate font-mono text-[13px] text-muted">{current?.slug ?? ' '}</span>
              </div>
            )}
            <ul className="mt-2 space-y-0.5">
              {sectionsFor(user?.role).map(({ slug, label, icon }) => (
                <li key={slug}>
                  <NavLink href={`/tenants/${tenantId}/${slug}`} active={section === slug} icon={icon}>
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </nav>

      <AccountMenu />
    </>
  );
}

function NavLink({ href, active, icon: Icon, children }: { href: string; active: boolean; icon: React.ComponentType<{ className?: string; strokeWidth?: number }>; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-10 items-center gap-3 rounded-lg px-3 text-[14.5px] transition-colors',
        active ? 'bg-surface-2 font-medium text-fg shadow-[inset_2px_0_0_var(--ink)]' : 'text-fg-2 hover:bg-surface-2/70 hover:text-fg',
      )}
    >
      <Icon className={cn('size-[18px] shrink-0', active ? 'text-fg' : 'text-muted')} strokeWidth={1.75} />
      {children}
    </Link>
  );
}

/** Shows the current tenant and lets you jump to another one, staying on the same section. */
function TenantSwitcher({ tenants, currentId, currentName, currentSlug, section }: { tenants?: Tenant[]; currentId: string; currentName?: string; currentSlug?: string; section?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 border border-border-strong bg-surface px-3 py-2 text-left hover:border-fg/40"
      >
        <span className="min-w-0">
          <span className="block truncate text-[14.5px] font-medium">{currentName ?? 'Loading…'}</span>
          <span className="block truncate font-mono text-[13px] text-muted">{currentSlug ?? ' '}</span>
        </span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted" aria-hidden />
      </button>

      {open ? (
        <div role="listbox" className="absolute inset-x-0 top-full z-10 mt-1 border border-border-strong bg-surface shadow-pop">
          <ul className="max-h-64 overflow-y-auto py-1">
            {(tenants ?? []).map((t) => (
              <li key={t.id}>
                <button
                  role="option"
                  aria-selected={t.id === currentId}
                  onClick={() => {
                    setOpen(false);
                    router.push(`/tenants/${t.id}/${section ?? 'knowledge'}`);
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-2"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[14.5px]">{t.name}</span>
                    <span className="block truncate font-mono text-[13px] text-muted">{t.slug}</span>
                  </span>
                  {t.id === currentId ? <Check className="size-4 shrink-0" aria-hidden /> : null}
                </button>
              </li>
            ))}
          </ul>
          <button
            onClick={() => {
              setOpen(false);
              setCreating(true);
            }}
            className="flex w-full items-center gap-2 border-t border-border px-3 py-2.5 text-[14.5px] text-fg-2 hover:bg-surface-2 hover:text-fg"
          >
            <Plus className="size-4" aria-hidden /> New tenant
          </button>
        </div>
      ) : null}
      {/* Portalled to <body>: the sidebar is transformed (it slides in as a drawer), which would trap a fixed dialog inside it. */}
      {creating ? createPortal(<CreateTenantDialog open onClose={() => setCreating(false)} />, document.body) : null}
    </div>
  );
}

function AccountMenu() {
  const router = useRouter();
  const { user } = useMe();
  const logout = useLogout();
  const [changing, setChanging] = useState(false);
  if (!user) return null;
  return (
    <div className="shrink-0 space-y-0.5 border-t border-border p-3">
      <div className="px-3 pb-2">
        <p className="truncate text-[14.5px] font-medium">{user.name || user.email}</p>
        <p className="truncate text-[13px] text-muted">
          {ROLE_LABEL[user.role]}
          {user.name ? ` · ${user.email}` : ''}
        </p>
      </div>
      <button onClick={() => setChanging(true)} className="flex h-10 w-full items-center gap-3 rounded-lg px-3 text-[14.5px] text-fg-2 hover:bg-surface-2 hover:text-fg">
        <KeyRound className="size-[18px] text-muted" strokeWidth={1.75} aria-hidden /> Change password
      </button>
      <button
        onClick={() => logout.mutate(undefined, { onSettled: () => router.replace('/login') })}
        className="flex h-10 w-full items-center gap-3 rounded-lg px-3 text-[14.5px] text-fg-2 hover:bg-surface-2 hover:text-fg"
      >
        <LogOut className="size-[18px] text-muted" strokeWidth={1.75} aria-hidden /> Sign out
      </button>
      {changing ? createPortal(<ChangePasswordDialog onClose={() => setChanging(false)} />, document.body) : null}
    </div>
  );
}
