import { type ReactNode, useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  AlertTriangle, Bike, Gauge, PanelLeftClose, SlidersHorizontal, PanelLeftOpen, Coins, History, KeyRound, Layers, LogOut, Megaphone, Package, Receipt, Rocket, Settings2, Store, Users, Wallet, Trophy, Headset, MessagesSquare } from 'lucide-react';
import { Logo } from '@/components/brand';
import goSimbolo from '@/assets/go-simbolo';
import { FullScreenLoader, UpdateBadge } from '@/components/layout';
import { Badge } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useAdmin, type AdminPerm } from '@/hooks/useAdmin';
import { cn } from '@/lib/cn';
import { apiGet, subscribeEvents } from '@/lib/api';
import { APP_VERSION, BUILD_ID } from '@/lib/version';

const NAV: { to: string; label: string; perm: AdminPerm; icon: ReactNode }[] = [
  { to: '/admin', label: 'Visão geral', perm: 'dashboard', icon: <Gauge className="h-4 w-4" /> },
  { to: '/admin/motoboys', label: 'Motoboys', perm: 'couriers', icon: <Bike className="h-4 w-4" /> },
  { to: '/admin/lojistas', label: 'Lojistas', perm: 'merchants', icon: <Store className="h-4 w-4" /> },
  { to: '/admin/pix', label: 'Solicitações Pix', perm: 'couriers', icon: <KeyRound className="h-4 w-4" /> },
  { to: '/admin/entregas', label: 'Entregas', perm: 'deliveries', icon: <Package className="h-4 w-4" /> },
  { to: '/admin/ocorrencias', label: 'Ocorrências', perm: 'deliveries', icon: <AlertTriangle className="h-4 w-4" /> },
  { to: '/admin/financeiro', label: 'Financeiro', perm: 'finance', icon: <Wallet className="h-4 w-4" /> },
  { to: '/admin/avisos', label: 'Avisos', perm: 'broadcast', icon: <Megaphone className="h-4 w-4" /> },
  { to: '/admin/suporte', label: 'Suporte', perm: 'support', icon: <Headset className="h-4 w-4" /> },
  { to: '/admin/comunidade', label: 'Comunidade e avaliações', perm: 'broadcast', icon: <MessagesSquare className="h-4 w-4" /> },
  { to: '/admin/tarifas', label: 'Tarifas e regras', perm: 'pricing', icon: <Receipt className="h-4 w-4" /> },
  { to: '/admin/equipe', label: 'Equipe', perm: 'team', icon: <Users className="h-4 w-4" /> },
  { to: '/admin/configuracoes', label: 'Configurações', perm: 'settings', icon: <Settings2 className="h-4 w-4" /> },
  { to: '/admin/auditoria', label: 'Auditoria', perm: 'audit', icon: <History className="h-4 w-4" /> },
];

export default function AdminLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('go-admin-sidebar-collapsed') === '1'
        || localStorage.getItem('go-admin-sidebar-hidden') === '1';
    } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('go-admin-sidebar-collapsed', sidebarCollapsed ? '1' : '0'); } catch { /* sem storage */ }
  }, [sidebarCollapsed]);
  const toggleSidebar = (
    <button type="button" onClick={() => setSidebarCollapsed((v) => !v)}
      aria-label={sidebarCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
      aria-expanded={!sidebarCollapsed}
      title={sidebarCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/10 text-white/80 transition hover:bg-white/20 hover:text-white">
      {sidebarCollapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
    </button>
  );
  const { profile, signOut } = useAuth();
  const { info, loading, can } = useAdmin();
  // Badge da aba Versão do app: quantos deploys aguardam o clique em
  // Atualizar (contagem do servidor; recheck a cada 5 min e ao voltar).
  const [pendingUpdates, setPendingUpdates] = useState(0);
  const isSuperadmin = !!info?.is_superadmin;
  useEffect(() => {
    if (!isSuperadmin) { setPendingUpdates(0); return; }
    let alive = true;
    const load = () => {
      apiGet<{ release: { pending_count?: number } }>(
        `/admin/app-release?app_version=${encodeURIComponent(APP_VERSION)}&build_id=${encodeURIComponent(BUILD_ID)}`,
      ).then((r) => { if (alive) setPendingUpdates(r.release.pending_count ?? 0); }).catch(() => undefined);
    };
    load();
    const t = setInterval(load, 5 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [isSuperadmin]);
  // Badge do Suporte: conversas aguardando + mensagens não lidas do plantão.
  const [supportBadge, setSupportBadge] = useState(0);
  const canSupport = can('support');
  useEffect(() => {
    if (!canSupport) { setSupportBadge(0); return; }
    let alive = true;
    const load = () => {
      apiGet<{ counts: { waiting: number; unread: number } | null }>('/admin/support/conversations?status=waiting')
        .then((r) => { if (alive) setSupportBadge((r.counts?.waiting ?? 0) + (r.counts?.unread ?? 0)); })
        .catch(() => undefined);
    };
    load();
    const off = subscribeEvents((event) => {
      if (event.type === 'support.message') load();
    });
    const t = setInterval(load, 60_000);
    return () => { alive = false; off(); clearInterval(t); };
  }, [canSupport]);
  // Badge de Solicitações Pix: alterações de chave aguardando +
  // saques solicitados aguardando transferência (superadmin).
  const [pixBadge, setPixBadge] = useState(0);
  const canCouriers = can('couriers');
  useEffect(() => {
    if (!canCouriers) { setPixBadge(0); return; }
    let alive = true;
    const load = () => {
      const keys = apiGet<{ pending_count: number }>('/admin/pix-requests?status=pending')
        .then((r) => r.pending_count ?? 0).catch(() => 0);
      const withdraws = isSuperadmin
        ? apiGet<{ pending_count: number }>('/admin/manual-withdraw-requests')
          .then((r) => r.pending_count ?? 0).catch(() => 0)
        : Promise.resolve(0);
      void Promise.all([keys, withdraws]).then(([a, b]) => {
        if (alive) setPixBadge(a + b);
      });
    };
    load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [canCouriers, isSuperadmin]);
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = pendingUpdates > 0 ? `(${pendingUpdates}) ${base}` : base;
  }, [pendingUpdates]);
  if (loading) return <FullScreenLoader />;
  if (!info?.active) {
    return <div className="grid min-h-dvh place-items-center p-6 text-center"><div><h1 className="text-xl font-bold">Acesso da equipe desativado</h1><button onClick={signOut} className="mt-4 font-semibold text-brand-orange">Sair</button></div></div>;
  }
  const items = NAV.filter((n) => can(n.perm));
  // Versão do app (botão Atualizar) é exclusiva do Super Admin.
  if (info.is_superadmin) items.push(
    { to: '/admin/dinamica', label: 'Dinâmica', perm: 'settings', icon: <SlidersHorizontal className="h-4 w-4" /> },
    { to: '/admin/desafios', label: 'Desafios', perm: 'settings', icon: <Trophy className="h-4 w-4" /> },
    { to: '/admin/planos', label: 'Planos', perm: 'settings', icon: <Layers className="h-4 w-4" /> },
    { to: '/admin/monetizacao', label: 'Configurações Financeiras', perm: 'settings', icon: <Coins className="h-4 w-4" /> },
    { to: '/admin/versao', label: 'Versão do app', perm: 'releases', icon: <Rocket className="h-4 w-4" /> },
  );
  const link = (n: (typeof NAV)[number], mobile = false) => {
    const collapsed = !mobile && sidebarCollapsed;
    return (
    <NavLink key={n.to} to={n.to} end={n.to === '/admin'}
      aria-label={collapsed ? n.label : undefined}
      title={collapsed ? n.label : undefined}
      className={({ isActive }) => cn('relative flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2.5 text-sm font-medium transition',
        collapsed && 'justify-center px-0',
        mobile ? (isActive ? 'bg-brand-orange text-white' : 'bg-white/10 text-white/80')
          : (isActive ? 'bg-go-gradient text-white shadow-lift' : 'text-white/70 hover:bg-white/5 hover:text-white'))}>
      {n.icon}{collapsed ? <span className="sr-only">{n.label}</span> : n.label}
      {n.to === '/admin/versao' && (
        <UpdateBadge count={pendingUpdates} className={collapsed ? 'absolute -right-1 -top-1' : 'ml-auto'} />
      )}
      {n.to === '/admin/suporte' && (
        <UpdateBadge count={supportBadge} className={collapsed ? 'absolute -right-1 -top-1' : 'ml-auto'} />
      )}
      {n.to === '/admin/pix' && (
        <UpdateBadge count={pixBadge} className={collapsed ? 'absolute -right-1 -top-1' : 'ml-auto'} />
      )}
    </NavLink>
    );
  };
  return (
    <div className="min-h-dvh bg-brand-bg lg:flex">
      <aside className={cn('sticky top-[calc(var(--go-top-banner,0px)+0.75rem)] m-3 mr-0 hidden h-[calc(100dvh-var(--go-top-banner,0px)-1.5rem)] shrink-0 flex-col rounded-4xl bg-brand-black p-4 text-white shadow-soft transition-[width] duration-200 lg:flex',
        sidebarCollapsed ? 'w-[4.5rem] items-center px-2' : 'w-64')}>
        {sidebarCollapsed ? (
          <div className="flex flex-col items-center gap-3">
            <img src={goSimbolo} alt="GO Delivery" className="h-11 w-auto" draggable={false} />
            {toggleSidebar}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <Logo dark size={30} />{toggleSidebar}
          </div>
        )}
        {!sidebarCollapsed && <Badge tone="orange" className="mt-3 w-fit">{info.is_superadmin ? 'Superadmin' : 'Equipe'}</Badge>}
        <nav className="no-scrollbar mt-6 w-full flex-1 space-y-1 overflow-y-auto">{items.map((n) => link(n))}</nav>
        <div className={cn('w-full border-t border-white/10 pt-3 text-sm', sidebarCollapsed && 'flex justify-center')}>
          {!sidebarCollapsed && <>
            <p className="truncate font-semibold">{profile?.full_name}</p>
            <p className="truncate text-xs text-white/50">{profile?.email}</p>
          </>}
          <button onClick={signOut} aria-label="Sair" title={sidebarCollapsed ? 'Sair' : undefined}
            className={cn('flex items-center gap-2 text-white/60 hover:text-white', !sidebarCollapsed && 'mt-3', sidebarCollapsed && 'grid h-9 w-9 place-items-center rounded-xl hover:bg-white/10')}>
            <LogOut className="h-4 w-4" />{sidebarCollapsed ? <span className="sr-only">Sair</span> : 'Sair'}
          </button>
        </div>
      </aside>
      <div className="sticky top-[var(--go-top-banner,0px)] z-20 bg-brand-black px-4 pb-3 text-white lg:hidden safe-top [--safe-top-pad:0.75rem]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">{toggleSidebar}<Logo dark size={26} /></div>
          <button onClick={signOut} aria-label="Sair" className="grid h-11 w-11 place-items-center rounded-xl hover:bg-white/10"><LogOut className="h-5 w-5 text-white/70" /></button>
        </div>
        {!sidebarCollapsed && <nav className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">{items.map((n) => link(n, true))}</nav>}
      </div>
      <main className="min-w-0 flex-1 p-4 pb-[calc(env(safe-area-inset-bottom,0px)+4rem)] md:p-8 xl:p-10">
        <Outlet />
      </main>
    </div>
  );
}

export function AdminPage({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1400px]">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-extrabold md:text-3xl">{title}</h1>{subtitle && <p className="text-sm text-brand-muted">{subtitle}</p>}</div>
        {actions}
      </div>
      {children}
    </div>
  );
}

export function RequirePerm({ perm, children }: { perm: AdminPerm; children: ReactNode }) {
  const { can, loading } = useAdmin();
  if (loading) return null;
  if (!can(perm)) return <div className="card p-8 text-center text-brand-muted">Você não tem permissão para esta área.</div>;
  return <>{children}</>;
}

export function RequireSuperAdmin({ children }: { children: ReactNode }) {
  const { info, loading } = useAdmin();
  if (loading) return null;
  if (!info?.active || !info.is_superadmin)
    return <div className="card p-8 text-center text-brand-muted">Área exclusiva do Super Admin.</div>;
  return <>{children}</>;
}
