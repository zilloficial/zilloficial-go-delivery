import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Bell, CheckCheck, Trash2 } from 'lucide-react';
import { EmptyState } from '@/components/brand';
import { BottomNav, courierNav, merchantNav, Page } from '@/components/layout';
import { Button, Skeleton, Spinner } from '@/components/ui';
import { useNotifications, type AppNotification } from '@/hooks/useNotifications';
import { useAuth } from '@/context/AuthProvider';
import { dateTime } from '@/lib/format';
import { notificationLink } from '@/lib/notificationLink';
import { cn } from '@/lib/cn';
import { clampSwipe, SWIPE_DELETE_WIDTH, swipeSnap } from '@/lib/notificationFeed';

/**
 * Linha que desliza para o lado revelando o Excluir escondido atrás —
 * nada de lixeira sempre visível. Toque e mouse arrastam igual; no
 * teclado, seta para a esquerda abre e Tab chega no Excluir.
 */
function SwipeRow({ n, open, onOpenChange, onTap, onDelete }: {
  n: AppNotification;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTap: () => void;
  onDelete: () => void;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number; base: number; moved: boolean } | null>(null);
  const offset = dragging ? dx : open ? -SWIPE_DELETE_WIDTH : 0;

  const onPointerDown = (e: React.PointerEvent) => {
    startRef.current = { x: e.clientX, y: e.clientY, base: open ? -SWIPE_DELETE_WIDTH : 0, moved: false };
    setDx(open ? -SWIPE_DELETE_WIDTH : 0);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const start = startRef.current;
    if (!start) return;
    const moveX = e.clientX - start.x;
    const moveY = e.clientY - start.y;
    if (!dragging && Math.abs(moveX) < 8) return;
    if (!dragging && Math.abs(moveY) > Math.abs(moveX)) { startRef.current = null; return; }
    start.moved = true;
    setDragging(true);
    setDx(clampSwipe(start.base + moveX));
  };
  const endDrag = () => {
    const start = startRef.current;
    startRef.current = null;
    if (!dragging) return;
    setDragging(false);
    onOpenChange(swipeSnap(dx) !== 0);
    // O clique que vem depois do arrastar não abre a notificação.
    if (start?.moved) suppressClickRef.current = true;
  };
  const suppressClickRef = useRef(false);

  return (
    <div className="relative overflow-hidden rounded-3xl">
      <button type="button" onClick={onDelete} tabIndex={open ? 0 : -1}
        aria-label={`Excluir notificação: ${n.title}`}
        className="absolute inset-y-0 right-0 grid place-items-center bg-red-600 text-white"
        style={{ width: SWIPE_DELETE_WIDTH }}>
        <span className="flex flex-col items-center gap-1 text-xs font-bold">
          <Trash2 className="h-5 w-5" />Excluir
        </span>
      </button>
      <button type="button"
        onClick={() => {
          if (suppressClickRef.current) { suppressClickRef.current = false; return; }
          if (open) { onOpenChange(false); return; }
          onTap();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); onOpenChange(true); }
          if (e.key === 'ArrowRight' || e.key === 'Escape') onOpenChange(false);
        }}
        style={{ transform: `translateX(${offset}px)`, touchAction: 'pan-y' }}
        className={cn(
          'relative flex h-full w-full select-none gap-3 p-4 text-left ring-1 ring-black/5 md:p-5',
          dragging ? '' : 'transition-transform duration-200',
          n.read_at ? 'bg-white' : 'bg-brand-orangeSoft',
        )}>
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white shadow-soft"><Bell className="h-4 w-4 text-brand-orange" /></div>
        <div className="flex-1">
          <p className="font-semibold">{n.title}</p>
          <p className="text-sm text-brand-muted">{n.body}</p>
          <p className="mt-1 text-xs text-brand-muted">{dateTime(n.created_at)}</p>
        </div>
        {!n.read_at && <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-brand-orange" />}
      </button>
    </div>
  );
}

export default function Notifications() {
  const nav = useNavigate();
  const { profile } = useAuth();
  const {
    items, loading, loadingMore, hasMore, unread,
    markAllRead, markRead, deleteOne, clearAll, loadMore,
  } = useNotifications();
  const [tab, setTab] = useState<'all' | 'deliveries' | 'system'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const isDelivery = (n: AppNotification) => !!n.data?.delivery_id || n.type.startsWith('delivery') || n.type.startsWith('offer');
  const visible = items.filter((n) => tab === 'all' || (tab === 'deliveries' ? isDelivery(n) : !isDelivery(n)));

  // Rolagem contínua estilo Instagram: perto do fim, carrega a próxima leva.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) void loadMore(); },
      { rootMargin: '400px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loadMore, visible.length]);

  // Tocou: marca como lida e abre direto no ponto mencionado.
  const open = (n: AppNotification) => {
    if (!n.read_at) markRead(n.id);
    const link = notificationLink(n.type, profile?.role, n.data);
    if (link) nav(link);
  };
  const clear = () => {
    if (confirm('Excluir todas as notificações? Isso apaga só as suas.')) {
      setOpenId(null);
      void clearAll();
    }
  };
  return (
    <div className="min-h-dvh bg-white">
      <header className="mx-auto flex w-full max-w-xl items-center gap-3 px-5 pb-3 safe-top [--safe-top-pad:1.25rem] md:max-w-3xl md:px-8 lg:max-w-5xl">
        <button onClick={() => nav(-1)} className="grid h-11 w-11 place-items-center rounded-2xl bg-brand-black text-white" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></button>
        <div className="flex-1">
          <h1 className="text-2xl font-extrabold md:text-3xl">Notificações</h1>
          <p className="text-sm text-brand-muted">{unread > 0 ? `${unread} não lida${unread > 1 ? 's' : ''}` : 'Tudo lido'}</p>
        </div>
        {unread > 0 && <Button variant="ghost" size="sm" onClick={markAllRead}><CheckCheck className="h-4 w-4" />Marcar lidas</Button>}
        {items.length > 0 && <Button variant="ghost" size="sm" onClick={clear}>Limpar</Button>}
      </header>
      <Page>
        <div className="mb-4 flex gap-2" role="tablist" aria-label="Filtrar notificações">
          {([['all', 'Todas'], ['deliveries', 'Entregas'], ['system', 'Sistema']] as const).map(([value, label]) => (
            <button key={value} role="tab" aria-selected={tab === value} onClick={() => { setTab(value); setOpenId(null); }}
              className={cn('rounded-full px-4 py-2 text-sm font-bold transition', tab === value ? 'bg-brand-orange text-white' : 'bg-brand-bg text-brand-muted')}>
              {label}
            </button>
          ))}
        </div>
        {loading ? <Skeleton className="h-40" /> : visible.length === 0 && !hasMore ? (
          <div className="card"><EmptyState art="coracao" title="Tudo em dia" text="Nenhuma notificação aqui." /></div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2" onPointerDown={(e) => {
            // Tocar fora da linha aberta fecha o Excluir.
            if (openId && !(e.target as HTMLElement).closest('[data-swipe-row]')) setOpenId(null);
          }}>
            {visible.map((n) => (
              <div key={n.id} data-swipe-row>
                <SwipeRow n={n} open={openId === n.id}
                  onOpenChange={(isOpen) => setOpenId(isOpen ? n.id : null)}
                  onTap={() => open(n)}
                  onDelete={() => { setOpenId(null); deleteOne(n.id); }} />
              </div>
            ))}
          </div>
        )}
        <div ref={sentinelRef} className="grid place-items-center py-6 text-sm text-brand-muted">
          {loadingMore ? (
            <span className="flex items-center gap-2"><Spinner className="h-4 w-4" />Carregando mais…</span>
          ) : !loading && items.length > 0 && !hasMore ? 'Você chegou ao fim' : null}
        </div>
      </Page>
      <BottomNav items={profile?.role === 'courier' ? courierNav : merchantNav} />
    </div>
  );
}
