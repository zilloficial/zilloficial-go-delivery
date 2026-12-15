import { type ReactNode, useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Bike, Gauge, PanelLeftClose, PanelLeftOpen, History, LogOut, Megaphone, Package, Receipt, Rocket, Settings2, Store, Users, Wallet,
} from 'lucide-react';
import { Logo } from '@/components/brand';
import { FullScreenLoader } from '@/components/layout';
import { Badge } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useAdmin, type AdminPerm } from '@/hooks/useAdmin';
import { cn } from '@/lib/cn';

const NAV: { to: string; label: string; perm: AdminPerm; icon: ReactNode }[] = [
  { to: '/admin', label: 'Visão geral', perm: 'dashboard', icon: <Gauge className="h-4 w-4" /> },
  { to: '/admin/motoboys', label: 'Motoboys', perm: 'couriers', icon: <Bike className="h-4 w-4" /> },
  { to: '/admin/lojistas', label: 'Lojistas', perm: 'merchants', icon: <Store className="h-4 w-4" /> },
  { to: '/admin/entregas', label: 'Entregas', perm: 'deliveries', icon: <Package className="h-4 w-4" /> },
  { to: '/admin/financeiro', label: 'Financeiro', perm: 'finance', icon: <Wallet className="h-4 w-4" /> },
  { to: '/admin/avisos', label: 'Avisos', perm: 'broadcast', icon: <Megaphone className="h-4 w-4" /> },
  { to: '/admin/tarifas', label: 'Tarifas e regras', perm: 'pricing', icon: <Receipt className="h-4 w-4" /> },
  { to: '/admin/equipe', label: 'Equipe', perm: 'team', icon: <Users className="h-4 w-4" /> },
  { to: '/admin/configuracoes', label: 'Configurações', perm: 'settings', icon: <Settings2 className="h-4 w-4" /> },
  { to: '/admin/auditoria', label: 'Auditoria', perm: 'audit', icon: <History className="h-4 w-4" /> },
  { to: '/admin/versao', label: 'Versão do app', perm: 'releases', icon: <Rocket className="h-4 w-4" /> },
];

export default function AdminLayout() {
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try { return localStorage.getItem('go-admin-sidebar-hidden') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('go-admin-sidebar-hidden', sidebarHidden ? '1' : '0'); } catch { /* sem storage */ }
  }, [sidebarHidden]);
  const toggleSidebar = (
    <button type="button" onClick={() => setSidebarHidden((v) => !v)}
      aria-label={sidebarHidden ? 'Exibir barra lateral' : 'Ocultar barra lateral'}
      aria-expanded={!sidebarHidden}
      title={sidebarHidden ? 'Exibir barra lateral' : 'Ocultar barra lateral'}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 text-white/80 transition hover:bg-white/20 hover:text-white">
      {sidebarHidden ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
    </button>
  );
  const { profile, signOut } = useAuth();
  const { info, loading, can } = useAdmin();
  if (loading) return <FullScreenLoader />;
  if (!info?.active) {
    return <div className="grid min-h-dvh place-items-center p-6 text-center"><div><h1 className="text-xl font-bold">Acesso da equipe desativado</h1><button onClick={signOut} className="mt-4 font-semibold text-brand-orange">Sair</button></div></div>;
  }
  const items = NAV.filter((n) => can(n.perm));
  if (info.is_superadmin) items.push({ to: '/admin/atualizacoes', label: 'Código e abertura', perm: 'releases', icon: <Rocket className="h-4 w-4" /> });
  const link = (n: (typeof NAV)[number], mobile = false) => (
    <NavLink key={n.to} to={n.to} end={n.to === '/admin'}
      className={({ isActive }) => cn('flex items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2.5 text-sm font-medium transition',
        mobile ? (isActive ? 'bg-brand-orange text-white' : 'bg-white/10 text-white/80')
          : (isActive ? 'bg-go-gradient text-white shadow-lift' : 'text-white/70 hover:bg-white/5 hover:text-white'))}>
      {n.icon}{n.label}
    </NavLink>
  );
  return (
    <div className="min-h-dvh bg-brand-bg lg:flex">
      {!sidebarHidden && <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col bg-brand-black p-4 text-white lg:flex">
        <div className="flex items-center justify-between gap-2"><Logo dark size={30} />{toggleSidebar}</div>
        <Badge tone="orange" className="mt-3 w-fit">{info.is_superadmin ? 'Superadmin' : 'Equipe'}</Badge>
        <nav className="no-scrollbar mt-6 flex-1 space-y-1 overflow-y-auto">{items.map((n) => link(n))}</nav>
        <div className="border-t border-white/10 pt-3 text-sm">
          <p className="truncate font-semibold">{profile?.full_name}</p>
          <p className="truncate text-xs text-white/50">{profile?.email}</p>
          <button onClick={signOut} className="mt-3 flex items-center gap-2 text-white/60 hover:text-white"><LogOut className="h-4 w-4" />Sair</button>
        </div>
      </aside>}
      <div className="sticky top-0 z-20 bg-brand-black px-4 pb-3 pt-3 text-white lg:hidden safe-top">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">{toggleSidebar}<Logo dark size={26} /></div>
          <button onClick={signOut} aria-label="Sair"><LogOut className="h-5 w-5 text-white/70" /></button>
        </div>
        {!sidebarHidden && <nav className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">{items.map((n) => link(n, true))}</nav>}
      </div>
      <main className="min-w-0 flex-1 p-4 pb-16 md:p-8">
        {sidebarHidden && (
          <div className="mb-4 hidden items-center gap-3 rounded-2xl bg-brand-black px-3 py-2 text-white lg:flex">
            {toggleSidebar}<span className="text-sm font-medium text-white/70">Barra lateral oculta</span>
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}

export function AdminPage({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl">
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
