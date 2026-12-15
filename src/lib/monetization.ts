/**
 * Modelo de monetização GO Delivery — tipos e cálculos de exibição.
 * Contrato da API (backend): ver endpoints /monetization/public,
 * /courier/me/subscription, /merchant/recharge/* e /admin/monetization/*.
 * Nenhum valor é inventado aqui: preço/taxas vêm sempre da API; os helpers
 * só reproduzem a conta (faixas) para prévia em tempo real.
 */
import { ApiError, apiUrl, deviceHeaders, getAccessToken, getRefreshToken, refreshTokens } from './api';

export type MonetizationModel = 'commission' | 'subscription' | 'hybrid' | 'go';
export type PayMethod = 'pix' | 'credit_card';

export interface RechargePackage {
  id: string;
  name: string;
  /** Valor pago pelo lojista (taxa já inclusa). */
  amount_cents: number;
  /** Saldo líquido que entra na carteira (amount − taxa). */
  credits_cents: number;
  fee_bps: number;
  fee_cents: number;
  total_cents: number;
  badge: string | null;
  sort: number;
  active?: boolean;
}

export interface RechargeTier {
  min_cents: number;
  max_cents: number | null;
  fee_bps: number;
}

export interface RechargeOptions {
  fee_enabled: boolean;
  fee_embedded?: boolean;
  /** Tarifa mínima vigente, p/ estimar "até X corridas". */
  base_fare_cents?: number;
  custom_min_cents: number;
  custom_max_cents: number;
  packages: RechargePackage[];
  tiers: RechargeTier[];
}

export interface MonetizationPublic {
  model: MonetizationModel;
  subscription: { enabled: boolean; price_cents: number; trial_enabled: boolean; trial_days: number };
  recharge: RechargeOptions;
}

export interface SubscriptionPayment {
  id: string;
  amount_cents: number;
  method: string;
  status: string;
  created_at: string;
  paid_at: string | null;
  receipt_url: string | null;
}

export interface CourierSubscription {
  plan_name: string;
  price_cents: number;
  status: string;
  status_label: string;
  started_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  next_due_at: string | null;
  days_remaining: number | null;
  progress_percent: number | null;
  trial: boolean;
  trial_ends_at: string | null;
  auto_renew: boolean;
  blocked: boolean;
  block_message: string | null;
  payments: SubscriptionPayment[];
}

export interface PaymentCharge {
  payment_id?: string;
  recharge_id?: string;
  status: string;
  amount_cents?: number;
  credits_cents?: number;
  fee_cents?: number;
  fee_bps?: number;
  total_cents?: number;
  pix_qr_code?: string | null;
  pix_copy_paste?: string | null;
  invoice_url?: string | null;
}

export interface MonetizationConfig {
  model: MonetizationModel;
  toggles: {
    subscriptions: boolean; commission: boolean; recharge_fee: boolean; trial: boolean;
    coupons: boolean; bonuses: boolean; auto_renew: boolean; delinquency_block: boolean;
  };
  subscription_price_cents: number;
  trial_enabled: boolean;
  trial_days: number;
  grace_days: number;
  commission_bps: number;
  custom_min_cents: number;
  custom_max_cents: number;
  has_previous: boolean;
}

/** 503 integration_not_configured: pagamentos ainda não configurados. */
export function isPaymentsNotConfigured(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'integration_not_configured' || e.status === 503);
}

export const PAYMENTS_NOT_CONFIGURED_MSG =
  'Os pagamentos ainda não estão configurados. Nenhuma cobrança foi feita — tente novamente quando a GO Delivery ativar o meio de pagamento.';

/** bps -> "4,99%" (sem zeros à direita desnecessários). */
export function pctFromBps(bps: number | null | undefined): string {
  const v = (bps ?? 0) / 100;
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
}

/** Taxa em centavos sobre o valor pago, arredondando como o servidor (half-up). */
export function feeCentsFor(creditsCents: number, feeBps: number): number {
  return Math.round((creditsCents * feeBps) / 10000);
}

/** Faixa aplicável ao valor pago (min inclusivo, max inclusivo ou aberto). */
export function tierFor(tiers: RechargeTier[], amountCents: number): RechargeTier | null {
  const sorted = [...tiers].sort((a, b) => a.min_cents - b.min_cents);
  return sorted.find((t) => amountCents >= t.min_cents && (t.max_cents == null || amountCents <= t.max_cents)) ?? null;
}

/** Corridas completas que o saldo cobre na tarifa mínima (piso). */
export function ridesForBalance(creditsCents: number, baseFareCents: number): number {
  if (!baseFareCents || baseFareCents <= 0) return 0;
  return Math.floor(creditsCents / baseFareCents);
}

export interface RechargeQuote {
  /** Valor pago pelo lojista (taxa inclusa) = total_cents. */
  amount_cents: number;
  /** Saldo líquido creditado (amount − taxa). */
  credits_cents: number;
  fee_bps: number;
  fee_cents: number;
  total_cents: number;
}

/** Prévia da recarga personalizada: paga X, taxa % de X embutida, saldo X − taxa. */
export function quoteCustomRecharge(
  amountCents: number,
  tiers: RechargeTier[],
  feeEnabled: boolean,
): RechargeQuote {
  const tier = feeEnabled ? tierFor(tiers, amountCents) : null;
  const fee_bps = tier?.fee_bps ?? 0;
  const fee_cents = feeEnabled ? feeCentsFor(amountCents, fee_bps) : 0;
  return {
    amount_cents: amountCents, credits_cents: amountCents - fee_cents,
    fee_bps, fee_cents, total_cents: amountCents,
  };
}

/** "1.234,56" | "1234.56" | "R$ 99,90" -> centavos (null se inválido). */
export function parseMoneyToCents(input: string): number | null {
  const s = input.replace(/[R$\s]/g, '').trim();
  if (!s) return null;
  const normalized = s.includes(',')
    ? s.replace(/\./g, '').replace(',', '.')
    : s;
  const v = Number(normalized);
  if (!Number.isFinite(v) || v < 0) return null;
  return Math.round(v * 100);
}

/** "7,5" | "7.5" -> bps (750); null se inválido. */
export function parsePercentToBps(input: string): number | null {
  const s = input.replace(/[%\s]/g, '').trim().replace(',', '.');
  if (!s) return null;
  const v = Number(s);
  if (!Number.isFinite(v)) return null;
  return Math.round(v * 100);
}

/**
 * Valida o rascunho de um pacote de créditos (mesma regra do servidor):
 * nome, valor pago positivo, taxa de 0% a menos de 100% e nenhum outro
 * pacote ATIVO com o mesmo valor. Retorna a mensagem do problema ou null.
 */
export function validatePackageDraft(d: {
  name: string;
  amountCents: number | null;
  feeBps: number | null;
  otherActiveAmounts: number[];
}): string | null {
  if (d.name.trim().length < 2) return 'Dê um nome ao pacote (mínimo 2 letras).';
  if (d.amountCents == null || d.amountCents <= 0) return 'Informe um valor de recarga maior que zero.';
  if (d.feeBps == null || d.feeBps < 0 || d.feeBps >= 10000) {
    return 'A taxa inclusa precisa ficar entre 0% e menos de 100%.';
  }
  if (d.otherActiveAmounts.includes(d.amountCents)) {
    return 'Já existe um pacote ativo com esse valor. Edite o existente ou desative-o antes.';
  }
  return null;
}

/** Centavos -> texto editável "99,90". */
export function centsToInput(cents: number | null | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2).replace('.', ',');
}

/** Data curta pt-BR com ano; "—" quando ausente/inválida. */
export function dateBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export const METHOD_LABEL: Record<string, string> = {
  pix: 'Pix', credit_card: 'Cartão de crédito', card: 'Cartão', app_credits: 'Créditos do app',
};

export const PAYMENT_STATUS_LABEL: Record<string, string> = {
  pending: 'Aguardando pagamento', awaiting_payment: 'Aguardando pagamento',
  paid: 'Pago', confirmed: 'Pago', approved: 'Pago',
  failed: 'Não aprovado', refused: 'Não aprovado', cancelled: 'Cancelado',
  refunded: 'Estornado', expired: 'Expirado',
};

/** Baixa arquivo autenticado da API (ex.: /admin/monetization/export.csv). */
export async function downloadApiFile(path: string, filename: string): Promise<void> {
  const get = () => {
    const token = getAccessToken();
    return fetch(`${apiUrl}${path}`, {
      headers: { ...deviceHeaders, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(60_000),
    });
  };
  let res = await get();
  if (res.status === 401 && getRefreshToken() && (await refreshTokens())) res = await get();
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new ApiError(data.error ?? 'internal_error', data.message ?? 'Não foi possível exportar agora.', res.status);
  }
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
