/**
 * Raio progressivo da distribuição. Espelha exatamente a função SQL `public.dispatch_radius_m`.
 * 0–14 s: 2 km · 15–29 s: 4 km · 30–59 s: 6 km · 60 s+: 10 km
 * Sem aceite após `NO_COURIER_TIMEOUT_S`, a busca é encerrada como "sem entregador".
 */
export const OFFER_TTL_S = 20;
export const NO_COURIER_TIMEOUT_S = 120;

export function dispatchRadiusMeters(elapsedSeconds: number): number {
  if (elapsedSeconds < 15) return 2000;
  if (elapsedSeconds < 30) return 4000;
  if (elapsedSeconds < 60) return 6000;
  return 10000;
}
