import { useEffect, useState } from 'react';
import { BottomNav, courierNav, Page, PageHeader } from '@/components/layout';
import { DeliveryItem } from '@/components/DeliveryItem';
import { EmptyState } from '@/components/brand';
import { Skeleton } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthProvider';

interface Row { id: string; code: string; status: string; created_at: string; pickup_name: string; dropoff_district: string; courier_payout_cents: number }

export default function CourierDeliveries() {
  const { profile } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!profile) return;
    supabase.from('deliveries').select('id, code, status, created_at, pickup_name, dropoff_district, courier_payout_cents')
      .eq('courier_id', profile.id).order('created_at', { ascending: false }).limit(200)
      .then(({ data }) => { setRows((data as Row[]) ?? []); setLoading(false); });
  }, [profile]);
  return (
    <div className="min-h-dvh bg-white">
      <PageHeader title="Minhas entregas" subtitle={`${rows.length} no histórico`} />
      <Page>
        {loading ? <Skeleton className="h-40" /> : rows.length === 0 ? <EmptyState title="Nenhuma entrega encontrada" text="Fique online para começar a receber entregas." /> : (
          <div className="card divide-y divide-black/5 p-2">
            {rows.map((r) => <DeliveryItem key={r.id} to={`/entregador/entrega/${r.id}`} code={r.code} status={r.status} title={r.pickup_name} subtitle={r.dropoff_district} amount={r.courier_payout_cents} at={r.created_at} />)}
          </div>
        )}
      </Page>
      <BottomNav items={courierNav} />
    </div>
  );
}
