import { useEffect, useState } from 'react';
import type { MapZone } from '@/components/map/MapView';
import { apiGet } from '@/lib/api';

/** Zonas de dinâmica ativas para mostrar nos mapas (lojista/motoboy/admin). */
export function useZones(): MapZone[] {
  const [zones, setZones] = useState<MapZone[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => apiGet<{ zones: MapZone[] }>('/zones')
      .then((r) => { if (alive) setZones(r.zones ?? []); })
      .catch(() => undefined);
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return zones;
}
