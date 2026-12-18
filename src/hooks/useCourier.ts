import { useCallback, useEffect, useState } from 'react';
import { apiGet, subscribeEvents } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';

export interface Courier {
  id: string; approval_status: 'pending' | 'in_review' | 'approved' | 'rejected'; approval_notes: string | null; is_online: boolean;
  pix_key_type: string | null; pix_key: string | null; pix_holder_name: string | null; onboarding_completed: boolean; is_test_account?: boolean;
}
export interface Vehicle { brand: string; model: string; year: number; color: string; plate: string }
export interface Wallet { available_cents: number; pending_cents: number }
export interface TodayStats { earnings_cents: number; deliveries: number; online_seconds: number; distance_m: number }

export interface ActiveDelivery {
  id: string; code?: string; status?: string; pickup_name?: string; recipient_name?: string;
  dropoff_district?: string; courier_payout_cents?: number; created_at?: string;
  queue_position?: number | null; leg_started_at?: string | null; picked_up_at?: string | null;
  /** Coordenadas para os pinos da fila no mapa (coleta antes, cliente depois). */
  pickup_lat?: number | string | null; pickup_lng?: number | string | null;
  dropoff_lat?: number | string | null; dropoff_lng?: number | string | null;
}

interface CourierMe {
  courier: Courier;
  vehicle: Vehicle | null;
  wallet: Wallet | null;
  active_delivery: { id: string } | string | null;
  active_deliveries?: ActiveDelivery[];
  max_active_deliveries?: number;
}

export function useCourier() {
  const { profile } = useAuth();
  const [courier, setCourier] = useState<Courier | null>(null);
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeDeliveries, setActiveDeliveries] = useState<ActiveDelivery[]>([]);
  const [maxActiveDeliveries, setMaxActiveDeliveries] = useState(3);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!profile) return;
    try {
      const data = await apiGet<CourierMe>('/courier/me');
      setCourier(data.courier);
      setVehicle(data.vehicle ?? null);
      setWallet(data.wallet ?? null);
      const list = data.active_deliveries
        ?? (data.active_delivery
          ? [{ id: typeof data.active_delivery === 'string' ? data.active_delivery : data.active_delivery.id }]
          : []);
      setActiveDeliveries(list);
      setActiveId(list[0]?.id ?? null);
      setMaxActiveDeliveries(data.max_active_deliveries ?? 3);
    } catch { /* mantém o estado anterior; a tela oferece atualizar */ }
    setLoading(false);
  }, [profile]);

  useEffect(() => {
    load();
    if (!profile) return;
    return subscribeEvents((event) => {
      if (event.type === 'wallet.updated') {
        const w = (event.data.wallet ?? event.data) as Partial<Wallet>;
        if (typeof w.available_cents === 'number' || typeof w.pending_cents === 'number') {
          setWallet((prev) => ({
            available_cents: w.available_cents ?? prev?.available_cents ?? 0,
            pending_cents: w.pending_cents ?? prev?.pending_cents ?? 0,
          }));
        } else load();
      }
      if (event.type === 'delivery.updated') load();
    });
  }, [load, profile]);

  return {
    courier, vehicle, wallet, activeId, activeDeliveries, maxActiveDeliveries,
    // Pode aceitar outra corrida sem finalizar as atuais (limite do Admin).
    canTakeMore: activeDeliveries.length < maxActiveDeliveries,
    loading, reload: load,
  };
}

export async function fetchTodayStats(): Promise<TodayStats> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Cuiaba';
  const empty: TodayStats = { earnings_cents: 0, deliveries: 0, online_seconds: 0, distance_m: 0 };
  try {
    const data = await apiGet<TodayStats | TodayStats[] | { stats: TodayStats }>(
      `/courier/me/today-stats?tz=${encodeURIComponent(tz)}`,
    );
    if (Array.isArray(data)) return data[0] ?? empty;
    return (data as { stats?: TodayStats }).stats ?? (data as TodayStats) ?? empty;
  } catch {
    return empty;
  }
}
