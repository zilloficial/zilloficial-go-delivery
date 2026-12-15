import { useFeatureReleased } from '@/hooks/useAppVersion';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Bell, Download, Home, Package, Plus, Share, User, Wallet, WifiOff, X } from 'lucide-react';
import { homeFor, useAuth, type Role } from '@/context/AuthProvider';
import { useOnline } from '@/hooks/useOnline';
import { useNotifications } from '@/hooks/useNotifications';
import { missingConfig } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Logo, Mascot } from './brand';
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

function BlockedScreen({ reason }: { reason: string | null }) {
  const { signOut } = useAuth();
  return (
    <div className="grid min-h-dvh place-items-center bg-white p-6 text-center">
      <div className="max-w-sm">
        <Mascot className="mx-auto h-44" />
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
          className="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-2 bg-brand-black py-2.5 text-sm font-medium text-white safe-top">
          <WifiOff className="h-4 w-4 text-brand-yellow" /> Sem conexão — tentando reconectar…
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// --------- Instalação PWA (Android: prompt nativo · iPhone: instruções)
interface BeforeInstallPromptEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
export function InstallPrompt({ legacy = false }: { legacy?: boolean }) {
  const ready = useFeatureReleased('1.2.0');
  const welcome = useLocation().pathname.replace(/\/+$/, '') === '/boas-vindas';
  useEffect(() => {
    if (legacy === ready || (!legacy && !welcome)) return;
    const manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = '/manifest.json';
    document.head.appendChild(manifest);
    return () => manifest.remove();
  }, [welcome, legacy, ready]);
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('go-install-dismissed') === '1');
  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone;
    if (standalone) return;
    const h = (e: Event) => { e.preventDefault(); setEvt(e as BeforeInstallPromptEvent); };
    window.addEventListener('beforeinstallprompt', h);
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) setIos(true);
    return () => window.removeEventListener('beforeinstallprompt', h);
  }, []);
  if (legacy === ready || (!legacy && !welcome) || hidden || (!evt && !ios)) return null;
  const close = () => { sessionStorage.setItem('go-install-dismissed', '1'); setHidden(true); };
  return (
    <div className={legacy ? "fixed inset-x-3 bottom-24 z-30 mx-auto max-w-md rounded-3xl bg-brand-black p-4 text-white shadow-2xl" : "relative mx-auto mt-4 max-w-md rounded-3xl bg-brand-black p-4 text-white shadow-2xl"}>
      <button onClick={close} className="absolute right-3 top-3 rounded-full p-1 text-white/60" aria-label="Fechar"><X className="h-4 w-4" /></button>
      <p className="pr-6 font-semibold">Instale o GO Delivery</p>
      {evt ? (
        <>
          <p className="mt-1 text-sm text-white/70">Acesso rápido pela tela inicial, em tela cheia.</p>
          <Button size="sm" className="mt-3" onClick={async () => { await evt.prompt(); close(); }}><Download className="h-4 w-4" />Instalar app</Button>
        </>
      ) : (
        <p className="mt-1 text-sm text-white/70">No Safari, toque em <Share className="inline h-4 w-4" /> <b>Compartilhar</b> e depois em <b>Adicionar à Tela de Início</b>.</p>
      )}
    </div>
  );
}

// --------- Cabeçalho e navegação inferior
export function NotificationBell({ to }: { to: string }) {
  const { unread } = useNotifications();
  return (
    <Link to={to} className="relative grid h-11 w-11 place-items-center rounded-2xl bg-brand-bg" aria-label="Notificações">
      <Bell className="h-5 w-5" />
      {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-brand-orange px-1 text-[10px] font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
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

interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean }
export function BottomNav({ items, action }: { items: NavItem[]; action?: { to: string; label: string } }) {
  const left = items.slice(0, 2), right = items.slice(2);
  const link = (i: NavItem) => (
    <NavLink key={i.to} to={i.to} end={i.end}
      className={({ isActive }) => cn('flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[11px] font-semibold transition', isActive ? 'text-brand-orange' : 'text-brand-muted')}>
      {({ isActive }) => (<>
        <span className={cn('grid h-8 w-14 place-items-center rounded-full transition', isActive && 'bg-orange-100')}>{i.icon}</span>
        {i.label}
      </>)}
    </NavLink>
  );
  return (
    <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-black/5 bg-white/90 backdrop-blur-xl safe-bottom">
      <div className="mx-auto flex max-w-xl items-end px-2">
        {left.map(link)}
        {action && (
          <Link to={action.to} className="-mt-6 flex flex-1 flex-col items-center gap-1 text-[11px] font-semibold text-brand-black" aria-label={action.label}>
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-go-gradient text-white shadow-lift"><Plus className="h-7 w-7" /></span>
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
  { to: '/lojista/financeiro', label: 'Financeiro', icon: <Wallet className="h-5 w-5" /> },
  { to: '/lojista/perfil', label: 'Perfil', icon: <User className="h-5 w-5" /> },
];
export const courierNav: NavItem[] = [
  { to: '/entregador', label: 'Início', icon: <Home className="h-5 w-5" />, end: true },
  { to: '/entregador/entregas', label: 'Entregas', icon: <Package className="h-5 w-5" /> },
  { to: '/entregador/ganhos', label: 'Ganhos', icon: <Wallet className="h-5 w-5" /> },
  { to: '/entregador/perfil', label: 'Perfil', icon: <User className="h-5 w-5" /> },
];

export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <header className="mx-auto flex max-w-xl items-center justify-between gap-3 px-5 pb-3 pt-5 safe-top">
      <div>
        <h1 className="text-2xl font-bold">{title}</h1>
        {subtitle && <p className="text-sm text-brand-muted">{subtitle}</p>}
      </div>
      {right}
    </header>
  );
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <main className={cn('mx-auto max-w-xl px-5 pb-32', className)}>{children}</main>;
}

export function ErrorScreen({ title = 'Algo deu errado', text, onRetry }: { title?: string; text?: string; onRetry?: () => void }) {
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6 text-center">
      <div>
        <Mascot className="mx-auto h-40" />
        <h2 className="mt-4 text-xl font-bold">{title}</h2>
        {text && <p className="mt-1 text-sm text-brand-muted">{text}</p>}
        {onRetry && <Button className="mt-5" onClick={onRetry}>Tentar novamente</Button>}
      </div>
    </div>
  );
}
