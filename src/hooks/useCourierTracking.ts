import { useEffect, useRef, useState } from 'react';
import { apiPost } from '@/lib/api';
import { geoErrorMessage, haversine, type LatLng } from '@/lib/geo';

export interface TrackingState {
  position: LatLng | null; accuracy: number | null; /** Rumo do GPS em graus; null parado/sem sinal. */ heading: number | null; lastSentAt: number | null; error: string | null; stale: boolean;
}

/**
 * GPS do motoboy com envio inteligente:
 *  - em entrega: a cada 5 s ou 15 m;  - livre (online): a cada 20 s ou 60 m.
 *  - fila de 1 posição pendente para reenviar após perda de conexão.
 *  - mantém a tela ligada (Wake Lock) enquanto online. Navegadores NÃO garantem GPS em segundo plano:
 *    a versão nativa (Capacitor) deve usar um plugin de background geolocation.
 */
export function useCourierTracking(enabled: boolean, inDelivery: boolean): TrackingState {
  const [state, setState] = useState<TrackingState>({ position: null, accuracy: null, heading: null, lastSentAt: null, error: null, stale: false });
  const last = useRef<{ at: number; pos: LatLng } | null>(null);
  const pending = useRef<GeolocationPosition | null>(null);
  const lastPos = useRef<GeolocationPosition | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    if (!enabled || !('geolocation' in navigator)) return;
    let wake: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request('screen').then((w) => { wake = w; }).catch(() => undefined);

    const minMs = inDelivery ? 5000 : 20000;
    const minM = inDelivery ? 15 : 60;

    const send = async (p: GeolocationPosition) => {
      if (sending.current) { pending.current = p; return; }
      sending.current = true;
      const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
      let failed = false;
      try {
        await apiPost('/courier/me/location', {
          lat: pos.lat, lng: pos.lng,
          // GPS parado manda heading/speed null — não enviar null (a API recusa)
          ...(p.coords.accuracy != null ? { accuracy: p.coords.accuracy } : {}),
          ...(p.coords.heading != null ? { heading: p.coords.heading } : {}),
          ...(p.coords.speed != null ? { speed: p.coords.speed } : {}),
        });
      } catch { failed = true; }
      sending.current = false;
      if (failed) { pending.current = p; setState((s) => ({ ...s, error: 'Falha ao enviar localização. Tentando novamente…' })); return; }
      last.current = { at: Date.now(), pos };
      setState((s) => ({ ...s, lastSentAt: Date.now(), error: null, stale: false }));
      if (pending.current && pending.current !== p) { const n = pending.current; pending.current = null; send(n); }
    };

    const watch = navigator.geolocation.watchPosition((p) => {
      lastPos.current = p;
      const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
      setState((s) => ({ ...s, position: pos, accuracy: p.coords.accuracy, heading: p.coords.heading }));
      const l = last.current;
      if (!l || Date.now() - l.at >= minMs || haversine(l.pos, pos) >= minM) send(p);
    }, (e) => setState((s) => ({ ...s, error: geoErrorMessage(e) })), { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });

    // detecta localização desatualizada e reenvia o pendente ao reconectar
    const tick = setInterval(() => {
      const stale = !last.current || Date.now() - last.current.at > 60000;
      setState((s) => (s.stale === stale ? s : { ...s, stale }));
      if (pending.current && navigator.onLine) { const n = pending.current; pending.current = null; send(n); return; }
      // Heartbeat: parado, o watchPosition pode não disparar — reenvia a última
      // posição para o servidor não considerar o GPS velho (idade na Dinâmica).
      if (lastPos.current && (!last.current || Date.now() - last.current.at >= 30000)) send(lastPos.current);
    }, 10000);
    const onOnline = () => { if (pending.current) { const n = pending.current; pending.current = null; send(n); } };
    window.addEventListener('online', onOnline);

    return () => {
      navigator.geolocation.clearWatch(watch);
      clearInterval(tick);
      window.removeEventListener('online', onOnline);
      wake?.release().catch(() => undefined);
    };
  }, [enabled, inDelivery]);

  return state;
}
