import type { LatLng } from '@/lib/geo';
import { nominatimGet } from '@/lib/nominatim';

/** Geocodifica um endereço digitado via Nominatim (OpenStreetMap), sem chave. */
export function useGeocoder() {
  return async (address: string): Promise<LatLng | null> => {
    try {
      const params = new URLSearchParams({
        format: 'jsonv2', countrycodes: 'br', limit: '1', 'accept-language': 'pt-BR', q: address,
      });
      const data = await nominatimGet<Array<{ lat: string; lon: string }>>('/search', params);
      if (!data) return null;
      const first = data?.[0];
      return first ? { lat: Number(first.lat), lng: Number(first.lon) } : null;
    } catch {
      return null;
    }
  };
}
