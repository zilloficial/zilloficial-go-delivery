import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthProvider';

export interface Merchant { id: string; trade_name: string; legal_name: string | null; cnpj: string | null; segment: string | null; logo_path: string | null; business_phone: string | null }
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
    const [{ data: m }, { data: a }] = await Promise.all([
      supabase.from('merchants').select('*').eq('id', profile.id).single(),
      supabase.rpc('merchant_default_address'),
    ]);
    setMerchant(m as Merchant);
    setAddress(((a as MerchantAddress[]) ?? [])[0] ?? null);
    setLoading(false);
  }, [profile]);
  useEffect(() => { load(); }, [load]);
  return { merchant, address, loading, reload: load };
}

/** Entregas do lojista com atualização em tempo real. */
export function useMerchantDeliveries(sinceIso?: string, limit = 50) {
  const { profile } = useAuth();
  const [rows, setRows] = useState<DeliveryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!profile) return;
    let q = supabase.from('deliveries').select('id, code, status, created_at, delivered_at, recipient_name, dropoff_address, dropoff_number, dropoff_district, price_total_cents, distance_m, courier_id, payment_method, package_category, merchant_order_number, cancel_reason')
      .eq('merchant_id', profile.id).order('created_at', { ascending: false }).limit(limit);
    if (sinceIso) q = q.gte('created_at', sinceIso);
    const { data } = await q;
    setRows((data as DeliveryRow[]) ?? []);
    setLoading(false);
  }, [profile, sinceIso, limit]);
  useEffect(() => {
    load();
    if (!profile) return;
    const ch = supabase.channel(`merchant-deliveries:${profile.id}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'deliveries', filter: `merchant_id=eq.${profile.id}` }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [load, profile, sinceIso]);
  return { rows, loading, reload: load };
}

export function startOfToday(): string {
  const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString();
}
