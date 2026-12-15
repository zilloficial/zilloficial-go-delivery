import { useMemo, useState } from 'react';
import { BottomNav, merchantNav, Page } from '@/components/layout';
import { CourierHero as GoHero } from '@/pages/courier/ui';
import { DeliveryItem } from '@/components/DeliveryItem';
import { EmptyState } from '@/components/brand';
import { Chips, Input, Skeleton } from '@/components/ui';
import { useMerchantDeliveries } from '@/hooks/useMerchant';
import { ACTIVE_STATUSES } from '@/lib/format';

type Filter = 'all' | 'active' | 'done' | 'cancelled';

export default function MerchantDeliveries() {
  const { rows, loading } = useMerchantDeliveries(undefined, 300);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const list = useMemo(() => rows.filter((d) => {
    if (filter === 'active' && !ACTIVE_STATUSES.includes(d.status)) return false;
    if (filter === 'done' && !['delivered', 'returned'].includes(d.status)) return false;
    if (filter === 'cancelled' && !['cancelled', 'payment_failed'].includes(d.status)) return false;
    const s = q.trim().toLowerCase();
    return !s || [d.code, d.recipient_name, d.dropoff_district, d.merchant_order_number ?? ''].some((x) => x.toLowerCase().includes(s));
  }), [rows, filter, q]);

  return (
    <div className="min-h-dvh bg-white">
      <GoHero wide title="Entregas" subtitle={`${rows.length} no histórico — acompanhe e veja o que foi entregue`} />
      <Page wide>
        <Input placeholder="Buscar por código, cliente, bairro ou pedido" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="no-scrollbar mt-3 overflow-x-auto">
          <Chips value={filter} onChange={setFilter} options={[
            { value: 'all', label: 'Todas' }, { value: 'active', label: 'Em andamento' }, { value: 'done', label: 'Concluídas' }, { value: 'cancelled', label: 'Canceladas' },
          ]} />
        </div>
        <div className="mt-4">
          {loading ? <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>
            : list.length === 0 ? <EmptyState title="Nenhuma entrega encontrada" text="Ajuste os filtros ou chame um motoboy." />
            : <div className="card divide-y divide-black/5 p-2">{list.map((d) => (
              <DeliveryItem key={d.id} to={`/lojista/entregas/${d.id}`} code={d.code} status={d.status} title={d.recipient_name}
                subtitle={d.dropoff_district} amount={d.price_total_cents} at={d.created_at} />
            ))}</div>}
        </div>
      </Page>
      <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}
