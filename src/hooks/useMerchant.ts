import { useCallback, useEffect, useState } from 'react';
import { apiGet, subscribeEvents, unwrapList } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';

export interface Merchant { is_test_account?:boolean; document_status?:string; document_notes?:string|null; id: string; trade_name: string; legal_name: string | null; cnpj: string | null; segment: string | null; what_sells?: string | null; storefront_path?: string | null; logo_path: string | null; business_phone: string | null }
export interface MerchantAddress { id: string; label: string; cep: string; street: string; number: string; district: string; city: string; state: string; complement: string | null; reference: string | null; lat: number; lng: number }
export interface DeliveryRow {
  id: string; code: string; status: string; created_at: string; delivered_at: string | null; recipient_name: string;
  dropoff_address: string; dropoff_number: string; dropoff_district: string; price_total_cents: number; distance_m: number;
  courier_id: string | null; payment_method: string; package_category: string; merchant_order_number: string | null; cancel_reason: string | null;
}

export function useMerchant() {
  const { profile } = useAuth();
  const [merchant, setMerchant] = useState<Merchant | null>(null);
  const [address, setAddress] = useState<MerchantAddress | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!profile) return;
    try {
      const data = await apiGet<{ merchant: Merchant; address: MerchantAddress | null }>('/merchant/me');
      setMerchant(data.merchant);
      setAddress(data.address ?? null);
    } catch { /* mantém o estado anterior */ }
    setLoading(false);
  }, [profile]);
  useEffect(() => { load(); }, [load]);
  return { merchant, address, loading, reload: load };
}

/** Entregas do lojista com atualização em tempo real (SSE delivery.updated). */
export function useMerchantDeliveries(sinceIso?: string, limit = 50) {
  const { profile } = useAuth();
  const [rows, setRows] = useState<DeliveryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!profile) return;
    const params = new URLSearchParams({ limit: String(limit) });
    if (sinceIso) params.set('since', sinceIso);
    try {
      const data = await apiGet<unknown>(`/deliveries?${params.toString()}`);
      setRows(unwrapList<DeliveryRow>(data, 'deliveries'));
    } catch { /* mantém a lista anterior */ }
    setLoading(false);
  }, [profile, sinceIso, limit]);
  useEffect(() => {
    load();
    if (!profile) return;
    return subscribeEvents((event) => {
      if (event.type === 'delivery.updated') load();
    });
  }, [load, profile]);
  return { rows, loading, reload: load };
}

export function startOfToday(): string {
  const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString();
}
