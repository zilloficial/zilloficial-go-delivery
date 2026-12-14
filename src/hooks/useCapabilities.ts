import { useEffect, useState } from 'react';
import { callFunction } from '@/lib/api';
import { isConfigured } from '@/lib/supabase';

export interface Capabilities {
  routes: boolean; payments: boolean; payments_environment: 'sandbox' | 'production'; payouts: boolean;
  push: boolean; vapid_public_key: string | null; delivery_code: boolean; identity_verification: boolean;
  maps_browser: boolean;
}

let cache: Capabilities | null = null;
const listeners = new Set<(c: Capabilities) => void>();

export const mapsKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

export function useCapabilities() {
  const [caps, setCaps] = useState<Capabilities | null>(cache);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (cache) return;
    listeners.add(setCaps);
    if (listeners.size === 1 && isConfigured) {
      callFunction<Omit<Capabilities, 'maps_browser'>>('capabilities', undefined, { auth: false })
        .then((c) => { cache = { ...c, maps_browser: !!mapsKey }; listeners.forEach((l) => l(cache!)); })
        .catch(() => setError(true));
    }
    return () => { listeners.delete(setCaps); };
  }, []);
  return { caps, error };
}
