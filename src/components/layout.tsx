import { useFeatureReleased, usePendingUpdateCount } from '@/hooks/useAppVersion';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Bell, Check, Download, Home, LogOut, MoreVertical, Package, PanelLeftClose, PanelLeftOpen, Plus, Share, SquarePlus, User, Users, Wallet, WifiOff, X, Headset, PlugZap } from 'lucide-react';
import { homeFor, useAuth, type Role } from '@/context/AuthProvider';
import { useOnline } from '@/hooks/useOnline';
import { useNotifications } from '@/hooks/useNotifications';
import { missingConfig } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Logo, Mascot } from './brand';
import goSimbolo from '@/assets/go-simbolo';
import mascoteCapacete from '@/assets/mascote-capacete';
import { Button, Spinner } from './ui';

export function FullScreenLoader() {
  return <div className="grid h-dvh place-items-center bg-white"><Spinner className="h-8 w-8" /></div>;
}

/** Tela exibida quando a URL da API não foi configurada no deploy. */
export function ConfigMissing() {
  return (
    <div className="grid min-h-dvh place-items-center bg-brand-black p-6 text-white">
      <div className="max-w-md text-center">
        <Logo dark size={40} className="justify-center" />
        <h1 className="mt-8 text-2xl font-bold">Configuração pendente</h1>
        <p className="mt-2 text-white/70">O app ainda não está conectado ao backend. Defina as variáveis abaixo no ambiente de deploy:</p>
        <ul className="mt-4 space-y-1 font-mono text-sm text-brand-yellow">{missingConfig.map((m) => <li key={m}>{m}</li>)}</ul>
        <p className="mt-6 text-xs text-white/50">Veja o arquivo docs/CREDENCIAIS.md no repositório.</p>
      </div>
    </div>
  );
}

export function RequireRole({ role }: { role: Role }) {
  const { session, profile, loading } = useAuth();
  const loc = useLocation();
  if (loading || (session && !profile)) return <FullScreenLoader />;
  if (!session) return <Navigate to="/entrar" replace state={{ from: loc.pathname }} />;
  if (profile!.role !== role) return <Navigate to={homeFor(profile!.role)} replace />;
  if (profile!.blocked_at) return <BlockedScreen reason={profile!.blocked_reason ?? null} />;
  return <Outlet />;
}

/** Página privada compartilhada por mais de um papel (ex.: /docs, só
 *  lojista e Admin). Deslogado cai no login sem ver o conteúdo. */
export function RequireRoles({ roles }: { roles: Role[] }) {
  const { session, profile, loading } = useAuth();
  const loc = useLocation();
  if (loading || (session && !profile)) return <FullScreenLoader />;
  if (!session) return <Navigate to="/entrar" replace state={{ from: loc.pathname }} />;
  if (!roles.includes(profile!.role)) return <Navigate to={homeFor(profile!.role)} replace />;
  if (profile!.blocked_at) return <BlockedScreen reason={profile!.blocked_reason ?? null} />;
  return <Outlet />;
}

function BlockedScreen({ reason }: { reason: string | null }) {
  const { signOut } = useAuth();
  return (
    <div className="grid min-h-dvh place-items-center bg-white p-6 text-center">
      <div className="max-w-sm">
        <Mascot art="bracos-cruzados" className="mx-auto h-44" />
        <h1 className="mt-4 text-2xl font-bold">Conta bloqueada</h1>
        <p className="mt-2 text-brand-muted">{reason ?? 'Sua conta foi bloqueada pela equipe GO Delivery.'} Fale com o suporte para regularizar.</p>
        <Button variant="outline" className="mt-6" onClick={signOut}>Sair</Button>
      </div>
    </div>
  );
}

export function OfflineBanner() {
  const online = useOnline();
  return (
    <AnimatePresence>
      {!online && (
        <motion.div initial={{ y: -60 }} animate={{ y: 0 }} exit={{ y: -60 }}
          className="fixed inset-x-0 top-[var(--go-top-banner,0px)] z-[60] flex items-center justify-center gap-2 bg-brand-black px-4 pb-2.5 text-center text-sm font-medium text-white safe-top [--safe-top-pad:0.625rem]">
          <WifiOff className="h-4 w-4 text-brand-yellow" /> Sem conexão — tentando reconectar…
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// --------- Instalação PWA: popup com passos iPhone/Android
interface BeforeInstallPromptEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
const INSTALL_DISMISS_KEY = 'go-install-dismissed-at';
const INSTALL_DISMISS_DAYS = 3;
function installDismissedRecently() {
  try {
    const at = Number(localStorage.getItem(INSTALL_DISMISS_KEY) ?? 0);
    return at > 0 && Date.now() - at < INSTALL_DISMISS_DAYS * 24 * 60 * 60 * 1000;
  } catch { return false; }
}
function Step({ n, icon, children }: { n: number; icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-go-gradient font-display text-sm font-bold text-white">{n}</span>
      <p className="pt-1.5 text-sm text-white/80">{children}</p>
      <span className="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 text-brand-orange">{icon}</span>
    </li>
  );
}
export function InstallPrompt({ legacy = false }: { legacy?: boolean }) {
  const ready = useFeatureReleased('1.2.0');
  const path = useLocation().pathname.replace(/\/+$/, '');
  const welcome = path === '/boas-vindas' || path === '/entrar' || path.startsWith('/cadastro');
  // Chat de suporte tem barra de digitar fixa embaixo: o flutuante legado
  // ficaria por cima dela.
  const supportChat = path.endsWith('/suporte');
  // O manifesto é fixo no index.html: injetar via JS só em algumas telas
  // fazia o atalho instalado de outra tela abrir no Safari, sem standalone.
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [platform, setPlatform] = useState<'android' | 'iphone'>('android');
  const [standalone, setStandalone] = useState(true);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone;
    if (isStandalone) return;
    setStandalone(false);
    const ua = navigator.userAgent;
    const ios = /iphone|ipad|ipod/i.test(ua);
    const android = /android/i.test(ua);
    setPlatform(ios ? 'iphone' : 'android');
    if ((ios || android) && !welcome && !installDismissedRecently()) setOpen(true);
    const h = (e: Event) => { e.preventDefault(); setEvt(e as BeforeInstallPromptEvent); if (!welcome && !installDismissedRecently()) setOpen(true); };
    const installed = () => { try { localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now())); } catch { /* sem storage */ } setOpen(false); setStandalone(true); };
    window.addEventListener('beforeinstallprompt', h);
    window.addEventListener('appinstalled', installed);
    return () => { window.removeEventListener('beforeinstallprompt', h); window.removeEventListener('appinstalled', installed); };
  }, [welcome]);
  // Legado flutuante nunca sobre as telas de entrada: lá o botão já é
  // inline, e o flutuante sobrepunha Entrar/campos em celular pequeno.
  if (legacy === ready || (!legacy && !welcome) || (legacy && (welcome || supportChat)) || standalone) return null;
  const dismiss = () => { try { localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now())); } catch { /* sem storage */ } setOpen(false); };
  return (
    <>
      <button onClick={() => setOpen(true)}
        className={legacy ? "fixed bottom-[calc(env(safe-area-inset-bottom,0px)+6.75rem)] left-1/2 z-30 flex min-h-11 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-brand-black px-4 py-2.5 text-sm font-semibold text-white shadow-2xl" : "mx-auto mt-4 flex items-center gap-2 rounded-full bg-brand-black px-4 py-2.5 text-sm font-semibold text-white shadow-lift"}>
        <Download className="h-4 w-4 text-brand-orange" /> Instalar aplicativo
      </button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[70] grid place-items-end overflow-y-auto bg-black/60 px-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] sm:place-items-center" role="dialog" aria-modal="true" aria-label="Como instalar o GO Delivery">
            <motion.div initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }}
              className="relative w-full max-w-md rounded-3xl bg-brand-black p-5 pb-6 text-white shadow-2xl">
              <button onClick={dismiss} className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-full bg-white/10 text-white/70" aria-label="Fechar"><X className="h-4 w-4" /></button>
              <div className="flex items-center gap-3 pr-8">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-go-gradient"><Download className="h-6 w-6 text-white" /></span>
                <div>
                  <p className="font-display text-lg font-bold leading-tight">Instale o GO Delivery</p>
                  <p className="text-sm text-white/60">Abre direto da tela inicial, em tela cheia, como aplicativo.</p>
                </div>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-1 rounded-2xl bg-white/10 p-1" role="tablist" aria-label="Seu aparelho">
                {(['android', 'iphone'] as const).map((p) => (
                  <button key={p} role="tab" aria-selected={platform === p} onClick={() => setPlatform(p)}
                    className={cn('rounded-xl py-2.5 text-sm font-bold transition', platform === p ? 'bg-go-gradient text-white' : 'text-white/60')}>
                    {p === 'android' ? 'Android' : 'iPhone'}
                  </button>
                ))}
              </div>
              {platform === 'android' ? (
                <div className="mt-5">
                  {evt && (
                    <Button className="w-full" onClick={async () => { await evt.prompt(); const choice = await evt.userChoice.catch(() => null); if (choice?.outcome === 'accepted') setOpen(false); else dismiss(); }}>
                      <Download className="h-5 w-5" /> Instalar agora
                    </Button>
                  )}
                  <ol className={cn('space-y-3', evt && 'mt-5')}>
                    <Step n={1} icon={<MoreVertical className="h-5 w-5" />}>Toque no menu <b className="text-white">⋮</b> do navegador, no canto da tela.</Step>
                    <Step n={2} icon={<Download className="h-5 w-5" />}>Toque em <b className="text-white">Instalar aplicativo</b> ou <b className="text-white">Adicionar à tela inicial</b>.</Step>
                    <Step n={3} icon={<Check className="h-5 w-5" />}>Confirme em <b className="text-white">Instalar</b> e pronto: o ícone aparece na tela inicial.</Step>
                  </ol>
                </div>
              ) : (
                <ol className="mt-5 space-y-3">
                  <Step n={1} icon={<Share className="h-5 w-5" />}>No Safari, toque em <b className="text-white">Compartilhar</b>, o quadrado com a seta para cima.</Step>
                  <Step n={2} icon={<SquarePlus className="h-5 w-5" />}>Role a lista e toque em <b className="text-white">Adicionar à Tela de Início</b>.</Step>
                  <Step n={3} icon={<Check className="h-5 w-5" />}>Toque em <b className="text-white">Adicionar</b> e pronto: o ícone aparece na tela inicial.</Step>
                </ol>
              )}
              <button onClick={dismiss} className="mt-6 w-full rounded-2xl bg-white/10 py-3 text-sm font-bold text-white/80">Agora não</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

// --------- Cabeçalho e navegação inferior
export function NotificationBell({ to }: { to: string }) {
  const { unread } = useNotifications();
  return (
    <Link to={to} className="relative grid h-11 min-h-[44px] w-11 min-w-[44px] place-items-center rounded-2xl bg-brand-bg" aria-label="Notificações">
      <Bell className="h-5 w-5" />
      {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-brand-orange px-1 text-caption font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
    </Link>
  );
}

export function Avatar({ url, name, size = 44 }: { url?: string | null; name?: string; size?: number }) {
  return url ? (
    <img src={url} alt={name} className="rounded-2xl object-cover" style={{ width: size, height: size }} />
  ) : (
    <div className="grid place-items-center rounded-2xl bg-go-gradient font-display font-bold text-white" style={{ width: size, height: size }}>
      {(name ?? '?').trim().charAt(0).toUpperCase()}
    </div>
  );
}

/** Badge numérico de atualizações pendentes, em cima do item/aba. */
export function UpdateBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span aria-label={`${count} ${count === 1 ? 'atualização disponível' : 'atualizações disponíveis'}`}
      className={cn('grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1 text-caption font-bold text-white shadow', className)}>
      {count > 9 ? '9+' : count}
    </span>
  );
}

interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean; badge?: number }
export function BottomNav({ items, action }: { items: NavItem[]; action?: { to: string; label: string; icon?: ReactNode } }) {
  const updates = usePendingUpdateCount();
  const withBadge = items.map((i) => (i.to.endsWith('/perfil') ? { ...i, badge: updates } : i));
  const left = withBadge.slice(0, 2), right = withBadge.slice(2);
  const link = (i: NavItem) => (
    <NavLink key={i.to} to={i.to} end={i.end}
      className={({ isActive }) => cn('flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-caption font-semibold transition', isActive ? 'text-brand-orange' : 'text-brand-muted')}>
      {({ isActive }) => (<>
        <span className={cn('relative grid h-8 w-14 place-items-center rounded-full transition', isActive && 'bg-brand-orange/15')}>
          {i.icon}
          {!!i.badge && <UpdateBadge count={i.badge} className="absolute -right-0.5 -top-1" />}
        </span>
        {i.label}
      </>)}
    </NavLink>
  );
  return (
    <nav className={cn('fixed inset-x-0 bottom-0 z-20 transform-gpu border-t border-black/5 bg-white/90 backdrop-blur-xl safe-bottom [--safe-bottom-pad:0.5rem]',
      items[0]?.to.startsWith('/lojista') && 'md:hidden')}>
      <div className="mx-auto flex max-w-xl items-end px-2 md:max-w-3xl">
        {left.map(link)}
        {action && (
          <Link to={action.to} className="-mt-7 flex flex-1 flex-col items-center gap-1 text-caption font-semibold text-brand-black" aria-label={action.label} title={action.label}>
            <span className="grid h-14 w-14 place-items-center rounded-full bg-go-gradient text-white shadow-lift ring-4 ring-white">{action.icon ?? <Plus className="h-7 w-7" />}</span>
          </Link>
        )}
        {right.map(link)}
      </div>
    </nav>
  );
}

export const merchantNav: NavItem[] = [
  { to: '/lojista', label: 'Início', icon: <Home className="h-5 w-5" />, end: true },
  { to: '/lojista/entregas', label: 'Entregas', icon: <Package className="h-5 w-5" /> },
  { to: '/lojista/financeiro', label: 'Carteira', icon: <Wallet className="h-5 w-5" /> },
  { to: '/lojista/perfil', label: 'Perfil', icon: <User className="h-5 w-5" /> },
];
export const courierNav: NavItem[] = [
  { to: '/entregador', label: 'Início', icon: <Home className="h-5 w-5" />, end: true },
  { to: '/entregador/entregas', label: 'Entregas', icon: <Package className="h-5 w-5" /> },
  { to: '/entregador/ganhos', label: 'Ganhos', icon: <Wallet className="h-5 w-5" /> },
  { to: '/entregador/perfil', label: 'Perfil', icon: <User className="h-5 w-5" /> },
];
/** Botão central destacado da navegação do motoboy: buscar entregas / ficar online.
 *  Arte do mascote GO (capacete) preenchendo a bolinha laranja, a pedido do dono. */
export const courierAction = {
  to: '/entregador',
  label: 'Buscar entregas',
  icon: <img src={mascoteCapacete} alt="" aria-hidden="true" draggable={false}
    className="h-[3.25rem] w-[3.25rem] select-none object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]" />,
};

export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <header className="mx-auto flex w-full max-w-xl items-center justify-between gap-3 px-5 pb-3 safe-top [--safe-top-pad:1.25rem] md:max-w-3xl md:px-8 lg:max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold">{title}</h1>
        {subtitle && <p className="text-sm text-brand-muted">{subtitle}</p>}
      </div>
      {right}
    </header>
  );
}

export function Page({ children, className, wide }: { children: ReactNode; className?: string; wide?: boolean }) {
  return <main className={cn('mx-auto w-full max-w-xl px-5 pb-32 md:max-w-3xl md:px-8 md:pb-16 lg:max-w-5xl', wide && 'md:max-w-7xl lg:max-w-7xl md:pb-12', className)}>{children}</main>;
}

/** Lojista desktop/tablet: barra lateral preta GO a partir de md; mobile igual.
 *  Recolhível (mesmo padrão do Admin): recolhida vira trilho de ícones com o
 *  botão de reabrir sempre visível. Rodapé é Sair (logout). */
export function MerchantShell() {
  const updates = usePendingUpdateCount();
  const { signOut } = useAuth();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('go-merchant-sidebar-collapsed') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('go-merchant-sidebar-collapsed', collapsed ? '1' : '0'); } catch { /* sem storage */ }
  }, [collapsed]);
  const items: NavItem[] = [
    ...merchantNav.slice(0, 1),
    { to: '/lojista/entregadores', label: 'Entregadores', icon: <Users className="h-5 w-5" /> },
    ...merchantNav.slice(1),
    { to: '/lojista/ocorrencias', label: 'Ocorrências', icon: <AlertTriangle className="h-5 w-5" /> },
    { to: '/lojista/notificacoes', label: 'Notificações', icon: <Bell className="h-5 w-5" /> },
    { to: '/lojista/suporte', label: 'Suporte GO', icon: <Headset className="h-5 w-5" /> },
    { to: '/lojista/integracao', label: 'Integração de pedidos', icon: <PlugZap className="h-5 w-5" /> },
  ];
  const toggle = (
    <button type="button" onClick={() => setCollapsed((v) => !v)}
      aria-label={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
      aria-expanded={!collapsed}
      title={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/10 text-white/80 transition hover:bg-white/20 hover:text-white">
      {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
    </button>
  );
  return (
    <div className={cn('transition-[padding] duration-200', collapsed ? 'md:pl-20' : 'md:pl-60')}>
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden flex-col bg-brand-black text-white transition-[width] duration-200 md:flex',
        collapsed ? 'w-20 items-center px-2 py-5' : 'w-60 p-5')}>
        {collapsed ? (
          <div className="flex flex-col items-center gap-3">
            <Link to="/lojista" aria-label="GO Delivery — início" title="GO Delivery — início"
              className="grid h-11 w-11 place-items-center rounded-xl transition hover:bg-white/10">
              <img src={goSimbolo} alt="" className="h-11 w-auto" draggable={false} />
            </Link>
            {toggle}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2"><Logo dark size={32} />{toggle}</div>
            <p className="mt-1 text-xs font-semibold uppercase tracking-widest text-brand-orange">Lojista</p>
          </>
        )}
        <nav className="mt-8 w-full space-y-1">
          {items.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.end}
              aria-label={collapsed ? i.label : undefined}
              title={collapsed ? i.label : undefined}
              className={({ isActive }) => cn('relative flex min-h-11 items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold transition',
                collapsed && 'justify-center px-0',
                isActive ? 'bg-go-gradient text-white' : 'text-white/70 hover:bg-white/10 hover:text-white')}>
              {i.icon}{collapsed ? <span className="sr-only">{i.label}</span> : i.label}
              {i.to.endsWith('/perfil') && (
                <UpdateBadge count={updates} className={collapsed ? 'absolute -right-1 -top-1' : 'ml-auto'} />
              )}
            </NavLink>
          ))}
        </nav>
        <button type="button" onClick={signOut} aria-label="Sair" title={collapsed ? 'Sair' : undefined}
          className={cn('mt-auto flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-white/10 px-4 py-3.5 font-bold text-white transition hover:bg-white/20',
            collapsed && 'w-11 px-0')}>
          <LogOut className="h-5 w-5" />{collapsed ? <span className="sr-only">Sair</span> : 'Sair'}
        </button>
      </aside>
      <Outlet />
    </div>
  );
}

export function ErrorScreen({ title = 'Algo deu errado', text, onRetry }: { title?: string; text?: string; onRetry?: () => void }) {
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6 text-center">
      <div>
        <Mascot art="bracos-cruzados" className="mx-auto h-40" />
        <h2 className="mt-4 text-xl font-bold">{title}</h2>
        {text && <p className="mt-1 text-sm text-brand-muted">{text}</p>}
        {onRetry && <Button className="mt-5" onClick={onRetry}>Tentar novamente</Button>}
      </div>
    </div>
  );
}
