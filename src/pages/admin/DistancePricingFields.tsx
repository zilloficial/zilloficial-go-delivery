import { Field, Input } from '@/components/ui';
import { brl } from '@/lib/format';
import { centsToInput, parseMoneyToCents } from '@/lib/monetization';
import {
  fareForDistance, kmLabel, normalizePricing,
  type DistancePricing, type RawPricing,
} from '@/lib/pricing';

/** Campos editáveis da tabela de distância (texto pt-BR, como nas outras telas). */
export interface DistancePricingForm {
  base: string;        // tarifa mínima (R$)
  includedKm: string;  // distância inclusa na tarifa mínima (km)
  tier1Km: string;     // faixa 1 vai até (km da rota)
  tier1PerKm: string;  // R$/km iniciado na faixa 1
  tier2PerKm: string;  // R$/km iniciado acima da faixa 1
  maxFare: string;     // teto do frete por entrega (R$)
}

export function formFromPricing(raw: RawPricing | null | undefined): DistancePricingForm {
  const p = normalizePricing(raw);
  const km = (v: number) => String(v).replace('.', ',');
  return {
    base: centsToInput(p.base_fare_cents),
    includedKm: km(p.included_distance_m / 1000),
    tier1Km: km(p.tier1_km),
    tier1PerKm: centsToInput(p.tier1_per_km_cents),
    tier2PerKm: centsToInput(p.tier2_per_km_cents),
    maxFare: centsToInput(p.max_fare_cents),
  };
}

const num = (v: string) => Number(v.replace(',', '.'));

/** null quando algum campo está inválido (faixa 1 precisa passar da distância inclusa). */
export function pricingFromForm(f: DistancePricingForm): DistancePricing | null {
  const base = parseMoneyToCents(f.base);
  const tier1PerKm = parseMoneyToCents(f.tier1PerKm);
  const tier2PerKm = parseMoneyToCents(f.tier2PerKm);
  const maxFare = parseMoneyToCents(f.maxFare);
  const includedKm = num(f.includedKm);
  const tier1Km = num(f.tier1Km);
  if (base == null || base <= 0 || tier1PerKm == null || tier2PerKm == null) return null;
  if (maxFare == null || maxFare < base) return null; // teto não pode ficar abaixo da tarifa mínima
  if (!Number.isFinite(includedKm) || includedKm < 0) return null;
  // tier1_km é inteiro na API (km da rota onde a faixa 1 termina).
  if (!Number.isInteger(tier1Km) || tier1Km <= includedKm) return null;
  return {
    base_fare_cents: base,
    included_distance_m: Math.round(includedKm * 1000),
    tier1_km: tier1Km,
    tier1_per_km_cents: tier1PerKm,
    tier2_per_km_cents: tier2PerKm,
    max_fare_cents: maxFare,
    per_km_cents: tier1PerKm,
  };
}

const EXAMPLE_KM = [2, 5, 10, 14, 20];

/**
 * Tabela de distância editável + simulação. Usado em Configurações
 * Financeiras, Tarifas e Dinâmica — uma tela só de campos, sem duplicar.
 */
export function DistancePricingFields({ value, onChange }: {
  value: DistancePricingForm;
  onChange: (f: DistancePricingForm) => void;
}) {
  const set = (patch: Partial<DistancePricingForm>) => onChange({ ...value, ...patch });
  const pricing = pricingFromForm(value);
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Tarifa mínima (R$)" hint="Valor da corrida curta.">
          <Input inputMode="decimal" value={value.base} onChange={(e) => set({ base: e.target.value })} />
        </Field>
        <Field label="Tarifa mínima até (km)" hint="Distância inclusa na tarifa mínima.">
          <Input inputMode="decimal" value={value.includedKm} onChange={(e) => set({ includedKm: e.target.value })} />
        </Field>
        <Field label="Faixa 1: R$ por km iniciado" hint="Km adicional (iniciado) depois da distância inclusa.">
          <Input inputMode="decimal" value={value.tier1PerKm} onChange={(e) => set({ tier1PerKm: e.target.value })} />
        </Field>
        <Field label="Faixa 1 vai até (km da rota)" hint="Número inteiro de km. Acima disso entra a faixa 2.">
          <Input inputMode="numeric" value={value.tier1Km} onChange={(e) => set({ tier1Km: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Field label="Faixa 2: R$ por km iniciado" hint="Km adicional (iniciado) acima da faixa 1.">
          <Input inputMode="decimal" value={value.tier2PerKm} onChange={(e) => set({ tier2PerKm: e.target.value })} />
        </Field>
        <Field label="Valor máximo por entrega (R$)" hint="Teto do frete: rota longa trava aqui.">
          <Input inputMode="decimal" value={value.maxFare} onChange={(e) => set({ maxFare: e.target.value })} />
        </Field>
      </div>

      {pricing ? (
        <>
          <p className="mt-4 rounded-2xl bg-brand-black p-4 text-sm leading-relaxed text-white">
            <b className="text-brand-yellow">{brl(pricing.base_fare_cents)}</b> até {kmLabel(pricing.included_distance_m / 1000)} km
            {' · '}<b className="text-brand-yellow">+{brl(pricing.tier1_per_km_cents)}</b> por km iniciado até {kmLabel(pricing.tier1_km)} km
            {' · '}<b className="text-brand-yellow">+{brl(pricing.tier2_per_km_cents)}</b> por km iniciado acima de {kmLabel(pricing.tier1_km)} km.
            {' '}Máximo de <b className="text-brand-yellow">{brl(pricing.max_fare_cents)}</b> por entrega.
            {' '}100% do frete é do entregador.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-brand-muted">
                  <th className="pb-2 font-semibold">Simulação (rota)</th>
                  {EXAMPLE_KM.map((km) => <th key={km} className="pb-2 font-semibold">{km} km</th>)}
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-black/5">
                  <td className="py-2 text-brand-muted">Lojista paga = entregador recebe</td>
                  {EXAMPLE_KM.map((km) => (
                    <td key={km} className="py-2 font-display font-bold">{brl(fareForDistance(km * 1000, pricing))}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="mt-4 text-sm font-medium text-red-600">
          Confira os valores: tarifa mínima maior que zero, valor máximo maior ou igual à tarifa mínima e a faixa 1 (km inteiro) precisa ir além da distância inclusa.
        </p>
      )}
    </div>
  );
}
