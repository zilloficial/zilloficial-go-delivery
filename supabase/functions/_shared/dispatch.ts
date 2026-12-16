/**
 * Raio progressivo da distribuição. Espelha exatamente a função SQL `public.dispatch_radius_m`.
 * 0–4 s: 3 km · 5–9 s: 6 km · 10 s+: 10 km (rápido: corrida aparece em 5–10 s)
 * Sem aceite após `NO_COURIER_TIMEOUT_S`, a busca é encerrada como "sem entregador".
 */
export const OFFER_TTL_S = 20;
export const NO_COURIER_TIMEOUT_S = 120;

export function dispatchRadiusMeters(elapsedSeconds: number): number {
  if (elapsedSeconds < 5) return 3000;
  if (elapsedSeconds < 10) return 6000;
  return 10000;
}
