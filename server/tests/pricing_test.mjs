// Tabela de distância: até 2km R$8; +R$1/km iniciado até 14km; acima +R$1,50/km.
import assert from 'node:assert';
import { calculatePrice } from '../dist/pricing.js';

const s = {
  base_fare_cents: 800, included_distance_m: 2000, per_km_cents: 100,
  tier1_km: 14, tier1_per_km_cents: 100, tier2_per_km_cents: 150, platform_fee_bps: 0,
};
const cases = [
  [0, 800], [1000, 800], [2000, 800], [2001, 900], [3000, 900], [3500, 1000],
  [5000, 1100], [10000, 1600], [14000, 2000], [14001, 2150], [15000, 2150],
  [20000, 2900], [30000, 4400],
];
for (const [m, cents] of cases) {
  const p = calculatePrice(m, s);
  assert.equal(p.total_cents, cents, `${m}m -> ${cents}`);
  assert.equal(p.courier_payout_cents, cents, '100% do entregador');
  assert.equal(p.platform_fee_cents, 0, 'sem comissão');
}
console.log(`pricing: ${cases.length} casos ok`);
