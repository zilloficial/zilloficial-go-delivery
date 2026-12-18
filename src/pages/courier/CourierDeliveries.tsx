import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronRight, Package } from 'lucide-react';
import { BottomNav, courierAction, courierNav, Page } from '@/components/layout';
import { DeliveryItem } from '@/components/DeliveryItem';
import { EmptyState } from '@/components/brand';
import { Chips, Skeleton } from '@/components/ui';
import { apiGet, subscribeEvents, unwrapList } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { brl, STATUS_LABEL } from '@/lib/format';
import { COURIER_ACTIVE_STATUSES, pickActiveDeliveries } from '@/lib/activeDeliveries';
import { CourierHero } from './ui';
import { PendingDeliveries } from './PendingDeliveries';
import { useCourier } from '@/hooks/useCourier';
import { Pagination, usePagination } from '@/components/Pagination';

interface Row { id: string; code: string; status: string; created_at: string; pickup_name: string; dropoff_district: string; courier_payout_cents: number; queue_position?: number | null }
type Filter = 'all' | 'active' | 'done' | 'cancelled';

const ACTIVE: readonly string[] = COURIER_ACTIVE_STATUSES;
const DONE = ['delivered', 'returned'];

export default function CourierDeliveries() {
  const { profile } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [params, setParams] = useSearchParams();
  const tab = params.get('aba') === 'minhas' ? 'minhas' : 'pendentes';
  const [pendingCount, setPendingCount] = useState(0);
  const { courier } = useCourier();
  const load = useCallback(() => {
    if (!profile) return;
    apiGet<unknown>('/deliveries?limit=200')
      .then((data) => { setRows(unwrapList<Row>(data, 'deliveries')); setLoading(false); })
      .catch(() => setLoading(false));
  }, [profile]);
  useEffect(load, [load]);
  // Entrega aceita/atualizada em outra tela aparece aqui sem recarregar:
  // evento em tempo real + voltar para a aba/app.
  useEffect(() => {
    if (!profile) return;
    const off = subscribeEvents((event) => { if (event.type === 'delivery.updated') load(); });
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', load);
    return () => { off(); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', load); };
  }, [load, profile]);

  // Em andamento sempre no topo, em qualquer aba: saiu da tela da
  // entrega sem querer, volta por aqui e abre a mesma corrida.
  const active = useMemo(() => pickActiveDeliveries(rows), [rows]);

  const done = rows.filter((r) => DONE.includes(r.status));
  const earned = done.reduce((s, r) => s + r.courier_payout_cents, 0);
  const visible = useMemo(() => rows.filter((r) =>
    filter === 'all' ? true
    : filter === 'active' ? ACTIVE.includes(r.status)
    : filter === 'done' ? DONE.includes(r.status)
    : r.status === 'cancelled'), [rows, filter]);
  const visiblePage = usePagination(visible, [filter]);

  return (
    <div className="min-h-dvh bg-white">
      <CourierHero title="Entregas" subtitle={tab === 'pendentes' ? 'Corridas aguardando aceite' : `${rows.length} no histórico`}>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-white/10 p-3">
            <p className="text-xs text-white/60">Concluídas</p>
            <p className="font-display text-xl font-extrabold">{done.length}</p>
          </div>
          <div className="rounded-2xl bg-white/10 p-3">
            <p className="text-xs text-white/60">Ganhos nas concluídas</p>
            <p className="font-display text-xl font-extrabold text-brand-yellow">{brl(earned)}</p>
          </div>
        </div>
      </CourierHero>
      <Page className="pt-4">
        {active.length > 0 && (
          <section aria-label="Entrega em andamento" className="mb-5 space-y-2">
            <h2 className="flex items-center gap-2 font-display text-base font-extrabold">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-brand-orange" />
              {active.length > 1 ? `${active.length} entregas em andamento` : 'Entrega em andamento'}
            </h2>
            {active.map((r, i) => (
              <Link key={r.id} to={`/entregador/entrega/${r.id}`}
                className="flex items-center gap-3 rounded-3xl bg-brand-black p-4 text-white shadow-soft transition hover:shadow-lift">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand-orange text-white">
                  <Package className="h-6 w-6" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">
                    {active.length > 1 ? `${i + 1}ª da fila · ` : ''}{r.pickup_name}
                    <span className="ml-2 text-xs font-normal text-white/60">{r.code}</span>
                  </span>
                  <span className="block truncate text-xs text-white/70">
                    {STATUS_LABEL[r.status] ?? r.status}
                    {r.dropoff_district ? ` · destino: ${r.dropoff_district}` : ''}
                  </span>
                  <span className="mt-0.5 block text-xs font-semibold text-brand-yellow">
                    Toque para abrir a entrega
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-display font-bold">{brl(r.courier_payout_cents)}</span>
                  <ChevronRight className="ml-auto h-5 w-5 text-white/60" />
                </span>
              </Link>
            ))}
          </section>
        )}
        <Chips value={tab} onChange={(v) => setParams(v === 'pendentes' ? { aba: 'pendentes' } : { aba: 'minhas' })} options={[
          { value: 'pendentes', label: pendingCount > 0 ? `Pendentes (${pendingCount})` : 'Pendentes' },
          { value: 'minhas', label: 'Minhas entregas' },
        ]} />
        {tab === 'pendentes' ? (
          <div className="mt-4">
            <PendingDeliveries online={!!courier?.is_online} onCountChange={setPendingCount} />
          </div>
        ) : (<>
        <div className="mt-4">
        <Chips value={filter} onChange={setFilter} options={[
          { value: 'all', label: 'Todas' }, { value: 'active', label: 'Em andamento' },
          { value: 'done', label: 'Concluídas' }, { value: 'cancelled', label: 'Canceladas' },
        ]} />
        <div className="mt-4">
          {loading ? <Skeleton className="h-40" /> : visible.length === 0
            ? <div className="card"><EmptyState title="Nenhuma entrega aqui" text={rows.length === 0 ? 'Fique online na tela inicial para começar a receber entregas.' : 'Nenhuma entrega neste filtro.'} /></div>
            : (
              <div className="card divide-y divide-black/5 p-2 md:grid md:grid-cols-2 md:gap-3 md:divide-y-0 md:bg-transparent md:p-0 md:shadow-none md:ring-0">
                {visiblePage.pageItems.map((r) => <DeliveryItem key={r.id} to={`/entregador/entrega/${r.id}`} code={r.code} status={r.status} title={r.pickup_name} subtitle={r.dropoff_district} amount={r.courier_payout_cents} at={r.created_at} />)}
              </div>
            )}
          {!loading && <Pagination page={visiblePage.page} totalPages={visiblePage.totalPages} total={visiblePage.total} onPage={visiblePage.setPage} />}
        </div>
        </div>
        </>)}
      </Page>
      <BottomNav items={courierNav} action={courierAction} />
    </div>
  );
}
