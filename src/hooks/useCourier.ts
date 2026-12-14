import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthProvider';

export interface Courier {
  id: string; approval_status: 'pending' | 'in_review' | 'approved' | 'rejected'; approval_notes: string | null; is_online: boolean;
  pix_key_type: string | null; pix_key: string | null; pix_holder_name: string | null; onboarding_completed: boolean;
}
export interface Vehicle { brand: string; model: string; year: number; color: string; plate: string }
export interface Wallet { available_cents: number; pending_cents: number }
export interface TodayStats { earnings_cents: number; deliveries: number; online_seconds: number; distance_m: number }

export function useCourier() {
  const { profile } = useAuth();
  const [courier, setCourier] = useState<Courier | null>(null);
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!profile) return;
    const [{ data: c }, { data: v }, { data: w }, { data: a }] = await Promise.all([
      supabase.from('couriers').select('*').eq('id', profile.id).single(),
      supabase.from('courier_vehicles').select('*').eq('courier_id', profile.id).maybeSingle(),
      supabase.from('wallets').select('available_cents, pending_cents').eq('courier_id', profile.id).maybeSingle(),
      supabase.from('deliveries').select('id').eq('courier_id', profile.id)
        .in('status', ['courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning']).maybeSingle(),
    ]);
    setCourier(c as Courier); setVehicle(v as Vehicle | null); setWallet(w as Wallet | null); setActiveId(a?.id ?? null);
    setLoading(false);
  }, [profile]);

  useEffect(() => {
    load();
    if (!profile) return;
    const ch = supabase.channel(`courier:${profile.id}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'wallets', filter: `courier_id=eq.${profile.id}` }, (p) => setWallet(p.new as Wallet))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'deliveries', filter: `courier_id=eq.${profile.id}` }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [load, profile]);

  return { courier, vehicle, wallet, activeId, loading, reload: load };
}

export async function fetchTodayStats(): Promise<TodayStats> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Cuiaba';
  const { data } = await supabase.rpc('courier_today_stats', { p_tz: tz });
  return ((data as TodayStats[]) ?? [])[0] ?? { earnings_cents: 0, deliveries: 0, online_seconds: 0, distance_m: 0 };
}
