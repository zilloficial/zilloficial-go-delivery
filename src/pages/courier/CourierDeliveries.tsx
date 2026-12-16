import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { BottomNav, courierAction, courierNav, Page } from '@/components/layout';
import { DeliveryItem } from '@/components/DeliveryItem';
import { EmptyState } from '@/components/brand';
import { Chips, Skeleton } from '@/components/ui';
import { apiGet, unwrapList } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { brl } from '@/lib/format';
import { CourierHero } from './ui';
import { PendingDeliveries } from './PendingDeliveries';
import { useCourier } from '@/hooks/useCourier';
import { Pagination, usePagination } from '@/components/Pagination';

interface Row { id: string; code: string; status: string; created_at: string; pickup_name: string; dropoff_district: string; courier_payout_cents: number }
type Filter = 'all' | 'active' | 'done' | 'cancelled';

const ACTIVE = ['courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning'];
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
  useEffect(() => {
    if (!profile) return;
    apiGet<unknown>('/deliveries?limit=200')
      .then((data) => { setRows(unwrapList<Row>(data, 'deliveries')); setLoading(false); })
      .catch(() => setLoading(false));
  }, [profile]);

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
