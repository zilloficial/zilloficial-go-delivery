import { openExternal } from './externalLink';

export interface LatLng { lat: number; lng: number }

/** Decodifica polyline do Google (encoded polyline algorithm). */
export function decodePolyline(encoded: string | null | undefined): LatLng[] {
  if (!encoded) return [];
  const pts: LatLng[] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let result = 0, shift = 0, b: number;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    result = 0; shift = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return pts;
}

export function haversine(a: LatLng, b: LatLng): number {
  const R = 6371000, toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function getCurrentPosition(timeout = 15000): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Seu navegador não oferece localização.'));
    navigator.geolocation.getCurrentPosition(resolve, (e) => {
      const err = new Error(geoErrorMessage(e)) as Error & { geoCode?: number };
      err.geoCode = e.code;
      reject(err);
    }, {
      enableHighAccuracy: true, timeout, maximumAge: 10000,
    });
  });
}

/**
 * Alvo do botão "minha localização": usa a posição já conhecida ou pede o
 * GPS na hora (com permissão). Sem posição e com GPS negado/indisponível,
 * lança o erro com a mensagem para a tela mostrar — nunca silêncio.
 */
export async function resolveLocateTarget(
  known: LatLng | null,
  getPosition: () => Promise<GeolocationPosition> = () => getCurrentPosition(),
): Promise<LatLng> {
  if (known) return known;
  const p = await getPosition();
  return { lat: p.coords.latitude, lng: p.coords.longitude };
}

export function geoErrorMessage(e: GeolocationPositionError): string {
  if (e.code === e.PERMISSION_DENIED) return 'Permissão de localização negada. Libere nas configurações do navegador.';
  if (e.code === e.TIMEOUT) return 'Não conseguimos obter sua localização a tempo.';
  return 'Localização indisponível no momento.';
}

export function openGoogleMaps(p: LatLng) {
  openExternal(`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=two-wheeler`);
}
export function openWaze(p: LatLng) {
  openExternal(`https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes`);
}
export function whatsappLink(phone: string, text = '') {
  const d = phone.replace(/\D/g, '');
  return `https://wa.me/${d.length <= 11 ? '55' + d : d}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

/** Estado da permissão de localização sem disparar pedido nenhum. */
export async function geoPermission(): Promise<PermissionState | 'unsupported' | 'unknown'> {
  if (!('geolocation' in navigator)) return 'unsupported';
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    return status.state;
  } catch { return 'unknown'; }
}

export const isGeoDenied = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { geoCode?: number }).geoCode === 1;
