/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import type { LatLng } from '@/lib/geo';

/** Geocodifica um endereço digitado (fallback quando o usuário preenche pelo CEP). */
export function useGeocoder() {
  const geocoding = useMapsLibrary('geocoding') as any;
  return async (address: string): Promise<LatLng | null> => {
    if (!geocoding) return null;
    const geocoder = new geocoding.Geocoder();
    const { results } = await geocoder.geocode({ address, region: 'br' });
    const loc = results?.[0]?.geometry?.location;
    return loc ? { lat: loc.lat(), lng: loc.lng() } : null;
  };
}
