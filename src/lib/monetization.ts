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

/** Disponibilidade do recebimento InfinitePay (só booleanos — nunca a chave). */
export interface InfinitePayAvailability {
  configured: boolean;
  enabled: boolean;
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
  /** Gateway selecionado pelo Admin: texto/checkout acompanham ele. */
  provider?: 'infinitepay' | 'woovi';
  /** Só presente com a InfinitePay selecionada. */
  infinitepay?: InfinitePayAvailability | null;
  /** Entregas estimadas que o saldo disponível ainda cobre (tarifa mínima). */
  estimated_rides_left?: number;
  /** true quando faltam ~10 entregas estimadas para o saldo acabar. */
  low_balance_warning?: boolean;
  /** false = saldo insuficiente para chamar entregadores. */
  can_call_couriers?: boolean;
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
  access_level?: 'free' | 'pro';
  access_level_label?: string;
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
  /** false = cobrança da assinatura desativada/não configurada no servidor. */
  payments_enabled?: boolean;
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
  /** 'infinitepay' = link de checkout (Pix ou cartão na página do provedor). */
  provider?: string;
  checkout_url?: string | null;
  expires_at?: string | null;
  capture_method?: string | null;
  paid_amount_cents?: number | null;
}

/** GET /merchant/recharge/:id — estado da recarga (polling da tela de espera). */
export interface RechargeStatus {
  recharge_id: string;
  status: string;
  credits_cents: number;
  total_cents: number;
  balance_cents: number;
  available_cents: number;
  checkout_url: string | null;
  expires_at: string | null;
  capture_method: string | null;
  paid_amount_cents: number | null;
}

/** GET /courier/me/subscription/payments/:id — estado da cobrança da mensalidade. */
export interface SubscriptionPaymentStatus {
  payment_id: string;
  status: string;
  amount_cents: number;
  checkout_url: string | null;
  expires_at: string | null;
  capture_method: string | null;
  paid_amount_cents: number | null;
  subscription?: CourierSubscription;
}

/** POST /payments/infinitepay/confirm-return — o servidor verifica; o front só repassa. */
export interface ConfirmReturnResult {
  status: string;
  kind: 'recharge' | 'subscription' | string;
}

export interface AdminInfinitePayPayment {
  kind: 'recharge' | 'subscription';
  id: string;
  payer_name: string | null;
  amount_cents: number;
  credits_cents: number | null;
  status: string;
  capture_method: string | null;
  paid_amount_cents: number | null;
  created_at: string;
  paid_at: string | null;
}

/** GET/PUT /admin/monetization/infinitepay — nunca contém a chave. */
export interface AdminInfinitePay {
  configured: boolean;
  handle_masked: string | null;
  environment: string | null;
  enabled: boolean;
  recharges_enabled: boolean;
  subscription_enabled: boolean;
  last_confirmed_at: string | null;
  recent: AdminInfinitePayPayment[];
}

export interface AdminInfinitePayTest {
  ok: boolean;
  configured: boolean;
  message: string;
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

/** 409 payments_disabled: recebimento desligado pelo admin. */
export function isPaymentsDisabled(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'payments_disabled' || e.status === 409);
}

export const PAYMENTS_DISABLED_MSG =
  'Os pagamentos estão desativados no momento. Nenhuma cobrança foi feita — tente novamente mais tarde.';

/** 422 insufficient_credits: saldo não cobre a entrega. */
export function isInsufficientCredits(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'insufficient_credits' || e.status === 422);
}

/** Mensagem honesta p/ erro de pagamento (503/409) ou null p/ usar a do servidor. */
export function paymentErrorMessage(e: unknown): string | null {
  if (isPaymentsNotConfigured(e)) return PAYMENTS_NOT_CONFIGURED_MSG;
  if (isPaymentsDisabled(e)) return PAYMENTS_DISABLED_MSG;
  return null;
}

/* ------------------------------------------------ InfinitePay: status/polling */

/** Status que significa "pago" (contrato: 'confirmed'; paid/approved por compat). */
export function isConfirmedStatus(status: string | null | undefined): boolean {
  return status === 'confirmed' || status === 'paid' || status === 'approved';
}

/** Status final sem pagamento: não adianta continuar consultando. */
export function isFailedStatus(status: string | null | undefined): boolean {
  return ['expired', 'cancelled', 'canceled', 'failed', 'refused', 'refunded'].includes(status ?? '');
}

export const PAYMENT_POLL_INTERVAL_MS = 4_000;
export const PAYMENT_POLL_TIMEOUT_MS = 10 * 60_000;

export type PaymentWaitPhase = 'waiting' | 'confirmed' | 'failed' | 'expired' | 'timeout';

/**
 * Fase da tela de espera a partir do status consultado. Link vencido
 * (expires_at no passado) sem confirmação vira 'expired' — mas o botão
 * "verificar de novo" continua valendo, porque pagamento feito num link
 * vencido ainda pode cair no webhook e ser creditado pelo servidor.
 */
export function paymentWaitPhase(args: {
  status: string | null | undefined;
  expiresAt?: string | null;
  startedAt: number;
  now: number;
  timeoutMs?: number;
}): PaymentWaitPhase {
  if (isConfirmedStatus(args.status)) return 'confirmed';
  if (args.status === 'expired') return 'expired';
  if (isFailedStatus(args.status)) return 'failed';
  const exp = args.expiresAt ? Date.parse(args.expiresAt) : NaN;
  if (Number.isFinite(exp) && exp <= args.now) return 'expired';
  if (args.now - args.startedAt >= (args.timeoutMs ?? PAYMENT_POLL_TIMEOUT_MS)) return 'timeout';
  return 'waiting';
}

/* ------------------------------------------- InfinitePay: retorno do checkout */

export const RETURN_PARAM_KEYS = [
  'order_nsu', 'transaction_nsu', 'slug', 'capture_method', 'receipt_url',
] as const;

export interface CheckoutReturnParams {
  order_nsu: string;
  transaction_nsu?: string;
  slug?: string;
  capture_method?: string;
  /** Só https — vem da URL, não renderizar esquema estranho como link. */
  receipt_url?: string;
}

/** Params que a InfinitePay anexa ao redirect_url; null se não é um retorno. */
export function parseReturnParams(search: string | URLSearchParams): CheckoutReturnParams | null {
  const p = typeof search === 'string' ? new URLSearchParams(search) : search;
  const order_nsu = p.get('order_nsu')?.trim();
  if (!order_nsu) return null;
  const out: CheckoutReturnParams = { order_nsu };
  const tx = p.get('transaction_nsu')?.trim();
  if (tx) out.transaction_nsu = tx;
  const slug = p.get('slug')?.trim();
  if (slug) out.slug = slug;
  const capture = p.get('capture_method')?.trim();
  if (capture) out.capture_method = capture;
  const receipt = p.get('receipt_url')?.trim();
  if (receipt && /^https:\/\//i.test(receipt)) out.receipt_url = receipt;
  return out;
}

/** Remove só os params de retorno, preservando o resto da query. */
export function stripReturnParams(search: string | URLSearchParams): string {
  const p = new URLSearchParams(typeof search === 'string' ? search : search.toString());
  for (const k of RETURN_PARAM_KEYS) p.delete(k);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/* ------------------------------------------------------ saldo do lojista */

/**
 * Teto de saldo negativo do lojista (regra do Zill, 2026-12-17):
 * o saldo de créditos nunca fica abaixo de -R$ 8,00. Espelha o piso
 * do servidor (migration 20261230_teto_negativo.sql).
 */
export const MERCHANT_NEGATIVE_FLOOR_CENTS = -800;

/** Mensagem do saldo negativo; no piso, explica o limite de -R$ 8,00. */
export function negativeBalanceMessage(availableCents: number | null | undefined): string {
  return availableCents != null && availableCents <= MERCHANT_NEGATIVE_FLOOR_CENTS
    ? 'Saldo negativo no limite de -R$ 8,00 — recarregue para voltar a chamar motoboy. A recarga desconta o negativo automaticamente.'
    : 'Saldo negativo — recarregue para voltar a chamar motoboy. A recarga desconta o negativo automaticamente.';
}

export type BalanceWarningLevel = 'none' | 'low' | 'blocked';

export interface BalanceWarning {
  level: BalanceWarningLevel;
  /** Entregas estimadas restantes na tarifa mínima (null = servidor não informou). */
  ridesLeft: number | null;
}

/**
 * Aviso de saldo a partir dos campos do servidor (options). Sem os campos
 * novos, estima pelas corridas que o disponível cobre na tarifa mínima:
 * abaixo de 1 corrida = bloqueado; até ~10 = aviso. Saldo desconhecido
 * (null) nunca inventa aviso nem bloqueio.
 */
export function balanceWarning(args: {
  availableCents: number | null | undefined;
  baseFareCents?: number | null;
  estimatedRidesLeft?: number | null;
  lowBalanceWarning?: boolean | null;
  canCallCouriers?: boolean | null;
}): BalanceWarning {
  const ridesLeft = args.estimatedRidesLeft
    ?? (args.availableCents != null && args.baseFareCents
      ? ridesForBalance(args.availableCents, args.baseFareCents)
      : null);
  if (args.canCallCouriers === false) return { level: 'blocked', ridesLeft };
  if (args.canCallCouriers == null && args.availableCents != null
    && args.baseFareCents != null && args.availableCents < args.baseFareCents) {
    return { level: 'blocked', ridesLeft };
  }
  if (args.lowBalanceWarning === true) return { level: 'low', ridesLeft };
  if (args.lowBalanceWarning == null && ridesLeft != null && ridesLeft <= 10) {
    return { level: 'low', ridesLeft };
  }
  return { level: 'none', ridesLeft };
}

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

/** Status honesto da recarga no histórico: pendente com link vencido é
 *  "Expirado" (continua visível), nunca some nem fica aguardando para
 *  sempre. Cancelada/paga passam como estão. */
export function effectiveRechargeStatus(
  status: string, expiresAt?: string | null, now: number = Date.now(),
): string {
  if ((status === 'pending' || status === 'awaiting_payment') && expiresAt) {
    const exp = new Date(expiresAt).getTime();
    if (!Number.isNaN(exp) && exp <= now) return 'expired';
  }
  return status;
}

export const PAYMENT_STATUS_LABEL: Record<string, string> = {
  pending: 'Aguardando pagamento', awaiting_payment: 'Aguardando pagamento',
  paid: 'Pago', confirmed: 'Pago', approved: 'Pago', credited: 'Pago',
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
