import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Bell, CheckCheck } from 'lucide-react';
import { EmptyState } from '@/components/brand';
import { BottomNav, courierNav, merchantNav, Page } from '@/components/layout';
import { Button, Skeleton } from '@/components/ui';
import { useNotifications } from '@/hooks/useNotifications';
import { useAuth } from '@/context/AuthProvider';
import { dateTime } from '@/lib/format';
import { notificationLink } from '@/lib/notificationLink';
import { cn } from '@/lib/cn';
import { Pagination, usePagination } from '@/components/Pagination';

export default function Notifications() {
  const nav = useNavigate();
  const { profile } = useAuth();
  const { items, loading, unread, markAllRead, markRead } = useNotifications();
  const [tab, setTab] = useState<'all' | 'deliveries' | 'system'>('all');
  const isDelivery = (n: (typeof items)[number]) => !!n.data?.delivery_id || n.type.startsWith('delivery') || n.type.startsWith('offer');
  const visible = items.filter((n) => tab === 'all' || (tab === 'deliveries' ? isDelivery(n) : !isDelivery(n)));
  const visiblePage = usePagination(visible, [tab]);
  // Tocou: marca como lida e abre direto no ponto mencionado.
  const open = (n: (typeof items)[number]) => {
    if (!n.read_at) markRead(n.id);
    const link = notificationLink(n.type, profile?.role, n.data);
    if (link) nav(link);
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
      </header>
      <Page>
        <div className="mb-4 flex gap-2" role="tablist" aria-label="Filtrar notificações">
          {([['all', 'Todas'], ['deliveries', 'Entregas'], ['system', 'Sistema']] as const).map(([value, label]) => (
            <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)}
              className={cn('rounded-full px-4 py-2 text-sm font-bold transition', tab === value ? 'bg-brand-orange text-white' : 'bg-brand-bg text-brand-muted')}>
              {label}
            </button>
          ))}
        </div>
        {loading ? <Skeleton className="h-40" /> : visible.length === 0 ? <div className="card"><EmptyState art="coracao" title="Tudo em dia" text="Nenhuma notificação aqui." /></div> : (
          <div className="grid gap-3 md:grid-cols-2">
            {visiblePage.pageItems.map((n) => (
              <button key={n.id} onClick={() => open(n)} className={cn('flex h-full w-full gap-3 rounded-3xl p-4 text-left ring-1 ring-black/5 transition hover:shadow-soft md:p-5', n.read_at ? 'bg-white' : 'bg-orange-50')}>
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white shadow-soft"><Bell className="h-4 w-4 text-brand-orange" /></div>
                <div className="flex-1">
                  <p className="font-semibold">{n.title}</p>
                  <p className="text-sm text-brand-muted">{n.body}</p>
                  <p className="mt-1 text-xs text-brand-muted">{dateTime(n.created_at)}</p>
                </div>
                {!n.read_at && <span className="mt-1 h-2.5 w-2.5 rounded-full bg-brand-orange" />}
              </button>
            ))}
          </div>
        )}
        {!loading && <Pagination page={visiblePage.page} totalPages={visiblePage.totalPages} total={visiblePage.total} onPage={visiblePage.setPage} />}
      </Page>
      <BottomNav items={profile?.role === 'courier' ? courierNav : merchantNav} />
    </div>
  );
}
