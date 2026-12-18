import { haversine, type LatLng } from './geo';

/**
 * Lógica pura do "seguir o entregador" no mapa.
 *
 * O mapa acompanha o entregador em tempo real: enquanto o destino (coleta
 * ou cliente) estiver perto o bastante para caber junto no quadro, a
 * câmera enquadra entregador + destino; longe, ela centra no entregador
 * com zoom de bairro. Arrastar o mapa pausa o seguir (quem chama guarda o
 * estado) e o botão "Seguir entregador" retoma.
 */

/** Acima desta distância entregador↔destino, enquadrar os dois afastaria demais. */
export const FOLLOW_FIT_MAX_M = 2500;

export type FollowCamera =
  | { mode: 'fit'; points: LatLng[] }
  | { mode: 'center'; center: LatLng; zoom: number };

export function followCamera(
  position: LatLng,
  include: LatLng[] = [],
  currentZoom = 15,
  opts: { heading?: number | null } = {},
): FollowCamera {
  const near = include.filter((p) => haversine(position, p) <= FOLLOW_FIT_MAX_M);
  // Navegação com rumo (tela de rota do motoboy) centra nele e gira o mapa;
  // acompanhamento (lojista/entregador) enquadra entregador + destino.
  if (opts.heading == null && near.length > 0) {
    return { mode: 'fit', points: [position, ...near] };
  }
  const minZoom = opts.heading != null ? 16 : 15;
  return {
    mode: 'center',
    center: position,
    zoom: Math.min(17, Math.max(currentZoom, minZoom)),
  };
}

/** Ponto intermediário entre duas posições do GPS (marcador desliza, não pula). */
export function interpolatePosition(a: LatLng, b: LatLng, t: number): LatLng {
  const k = Math.min(1, Math.max(0, t));
  return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k };
}

/** Salto grande demais para animar (GPS reacordou longe): vai direto. */
export function shouldAnimateMarker(from: LatLng, to: LatLng): boolean {
  const d = haversine(from, to);
  return d > 2 && d < 2000;
}
