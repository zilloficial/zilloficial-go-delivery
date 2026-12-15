import type { LatLng } from '@/lib/geo';

/** Geocodifica um endereço digitado via Nominatim (OpenStreetMap), sem chave. */
export function useGeocoder() {
  return async (address: string): Promise<LatLng | null> => {
    try {
      const params = new URLSearchParams({
        format: 'jsonv2', countrycodes: 'br', limit: '1', 'accept-language': 'pt-BR', q: address,
      });
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
      if (!res.ok) return null;
      const data = (await res.json()) as Array<{ lat: string; lon: string }>;
      const first = data?.[0];
      return first ? { lat: Number(first.lat), lng: Number(first.lon) } : null;
    } catch {
      return null;
    }
  };
}
