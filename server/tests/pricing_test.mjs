// Tabela de distância com teto (dono 16/12/2026): mínimo R$8 até 2km,
// +R$1/km iniciado até 14km, +R$1,50/km acima, MÁXIMO R$15 por entrega.
// Mesma conta da tela (src/lib/pricing.ts fareForDistance).
import assert from 'node:assert';
process.env.DATABASE_URL ??= 'postgres://u:p@localhost:5432/db';
process.env.JWT_SECRET ??= 'k7f2'.repeat(10);
const { calculatePrice } = await import('../dist/pricing.js');
const { priceWithZone } = await import('../dist/zones.js');

const s = {
  base_fare_cents: 800, included_distance_m: 2000, per_km_cents: 100,
  tier1_km: 14, tier1_per_km_cents: 100, tier2_per_km_cents: 150,
  max_fare_cents: 1500, platform_fee_bps: 0,
};
const cases = [
  [0, 800], [1000, 800], [2000, 800],           // curta: tarifa mínima
  [2001, 900], [3000, 900], [3500, 1000],
  [5000, 1100], [9000, 1500],                    // média pela tabela / teto exato
  [10000, 1500], [14000, 1500], [18700, 1500],   // longa: trava em R$ 15
  [20000, 1500], [60000, 1500],
];
for (const [m, cents] of cases) {
  const p = calculatePrice(m, s);
  assert.equal(p.total_cents, cents, `${m}m -> ${cents}`);
  assert.equal(p.courier_payout_cents, cents, 'motoboy recebe 100% do valor com teto');
  assert.equal(p.platform_fee_cents, 0, 'sem comissão');
  assert.equal(p.base_fare_cents + p.extra_cents, cents, 'breakdown fecha com o total');
}
// Sem max_fare_cents na config (API/banco antigo): padrão R$ 15.
assert.equal(calculatePrice(20000, { ...s, max_fare_cents: undefined }).total_cents, 1500);
// Teto configurável maior volta a valer a tabela.
assert.equal(calculatePrice(20000, { ...s, max_fare_cents: 2900 }).total_cents, 2900);
// Dinâmica de zona não fura o teto nem derruba abaixo da tarifa mínima.
const zone = (mult) => ({ id: 'z', name: 'Z', kind: 'circle', center_lat: 0, center_lng: 0,
  radius_m: 1000, polygon: [], multiplier_bps: mult, base_fare_cents: null,
  per_km_cents: null, dispatch_radius_initial_m: null, color: '#000', active: true });
assert.equal(priceWithZone(5000, s, zone(30000)).total_cents, 1500, 'zona 3x trava no teto');
assert.equal(priceWithZone(1000, s, zone(1000)).total_cents, 800, 'zona 0,1x não cai da mínima');
console.log(`pricing: ${cases.length} casos + teto/zona ok`);
