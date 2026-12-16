import { config, env, infinitepayConfigured, infinitepayHandle } from './config';
import { ApiError } from './errors';

/**
 * Cliente InfinitePay — Checkout Integrado (recebimento via link).
 *
 * Fatos da doc oficial (conferidos em 2026-12-15):
 *  - POST /links cria o link (Pix taxa zero; cartão sempre ligado, não dá
 *    para desligar; assured_installments: 0 repassa a taxa do cartão ao
 *    pagador). Exige header X-Api-Key.
 *  - Webhook NÃO tem assinatura: nunca creditar pelo payload/redirect.
 *    A prova é POST /payment_check retornar paid=true.
 *  - payment_check: amount = valor original do link; paid_amount pode ser
 *    MAIOR (parcelado com taxa repassada). Validar amount == esperado e
 *    paid_amount >= esperado — nunca igualdade de paid_amount.
 *  - Sem split/subcontas/recorrência/estorno pela API.
 *
 * A API Key vive só no ambiente do servidor: vai no header e nunca é
 * logada, retornada ou embutida em mensagem de erro.
 */

const BASE_URL = 'https://api.checkout.infinitepay.io';
const TIMEOUT_MS = 30_000;

export { infinitepayConfigured, infinitepayHandle };

/** Handle mascarado para o Admin (ex.: estefane-silva-722 → estef•••-722). */
export function maskHandle(handle: string | null | undefined): string | null {
  if (!handle) return null;
  if (handle.length <= 4) return '•••';
  if (handle.length <= 9) return `${handle.slice(0, 2)}•••${handle.slice(-2)}`;
  return `${handle.slice(0, 5)}•••${handle.slice(-4)}`;
}

export interface InfinitePayCustomer {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  /** CPF (11) ou CNPJ (14) cadastrado de quem paga, só dígitos. */
  tax_id?: string | null;
}

/**
 * Telefone do comprador em E.164 (+55DDDnumero), formato que o checkout
 * reconhece para pré-preencher o contato e mandar o código de verificação
 * para quem paga. Sem o DDI o pré-preenchimento é ignorado e o checkout
 * pode reaproveitar dados da conta do vendedor (código foi para a titular
 * no teste do dono em 2026-12-15). Inválido/ausente → undefined: a
 * cobrança segue só com o que existir, nunca inventa número.
 */
export function normalizePhoneE164(phone: string | null | undefined): string | undefined {
  let digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = digits.slice(1); // 0 + DDD
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    const ddd = digits.slice(2, 4);
    if (ddd[0] === '0') return undefined;
    return `+${digits}`;
  }
  return undefined;
}

/**
 * CPF/CNPJ cadastrado, só dígitos (11 ou 14). A doc oficial do Checkout
 * Integrado lista customer como name/email/phone_number; o campo de
 * documento do checkout é opcional e o tax_id vai para pré-preenchê-lo.
 * Ausente/inválido -> undefined: nunca inventa documento.
 */
export function normalizeTaxId(taxId: string | null | undefined): string | undefined {
  const digits = (taxId ?? '').replace(/\D/g, '');
  if (digits.length !== 11 && digits.length !== 14) return undefined;
  if (/^(\d)\1+$/.test(digits)) return undefined;
  return digits;
}

function customerPayload(
  customer?: InfinitePayCustomer, includeTaxId = true,
): Record<string, string> | undefined {
  if (!customer) return undefined;
  const out: Record<string, string> = {};
  if (customer.name?.trim()) out.name = customer.name.trim().slice(0, 120);
  if (customer.email?.includes('@')) out.email = customer.email.trim().slice(0, 160);
  const phone = normalizePhoneE164(customer.phone);
  if (phone) out.phone_number = phone;
  const taxId = includeTaxId ? normalizeTaxId(customer.tax_id) : undefined;
  if (taxId) out.tax_id = taxId;
  return Object.keys(out).length ? out : undefined;
}

interface ProviderResponse {
  status: number;
  data: Record<string, unknown>;
}

function providerError(status: number, data: Record<string, unknown>): ApiError {
  const raw = [data.message, data.error, data.description]
    .find((v): v is string => typeof v === 'string' && v.trim() !== '');
  let detail = raw ? raw.trim().slice(0, 200) : `HTTP ${status}`;
  const key = env('INFINITEPAY_API_KEY');
  if (key && detail.includes(key)) detail = detail.split(key).join('[oculto]');
  detail = detail.replace(/\d[\d.\-/ ]{9,}\d/g, '[oculto]');
  const err = new ApiError(502, 'payment_provider_error', `InfinitePay: ${detail}`);
  (err as ApiError & { providerStatus?: number }).providerStatus = status;
  return err;
}

async function infinitepayRequest(path: string, body: unknown): Promise<ProviderResponse> {
  const key = env('INFINITEPAY_API_KEY');
  const handle = infinitepayHandle();
  if (!key || !handle) {
    throw new ApiError(503, 'integration_not_configured',
      'Pagamentos (InfinitePay) ainda não configurados no servidor.');
  }
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'GO-Delivery',
        'X-Api-Key': key,
      },
      body: JSON.stringify(body),
      // Sem timeout, um gateway travado segura requisição de dinheiro.
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(502, 'payment_provider_error',
      'InfinitePay indisponível no momento. Tente novamente em instantes.');
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>;
    } catch {
      if (res.ok) {
        throw new ApiError(502, 'payment_provider_error',
          `InfinitePay: resposta inválida (HTTP ${res.status})`);
      }
    }
  }
  return { status: res.status, data };
}

export interface CreateLinkInput {
  /** Id da cobrança no GO (uuid) — volta no webhook/redirect. */
  orderNsu: string;
  amountCents: number;
  description: string;
  redirectUrl: string;
  webhookUrl: string;
  customer?: InfinitePayCustomer;
  /** Validade do link (padrão: +1h). */
  expiresAt?: Date;
}

export interface CreatedLink {
  checkout_url: string;
  expires_at: string;
}

/** Cria o link de pagamento (single_payment, +1h, sem endereço de entrega). */
export async function createInfinitePayLink(input: CreateLinkInput): Promise<CreatedLink> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new ApiError(400, 'invalid_amount', 'Valor da cobrança inválido.');
  }
  const expiresAt = input.expiresAt ?? new Date(Date.now() + 3600_000);
  const requestLink = (customer?: Record<string, string>) => infinitepayRequest('/links', {
    handle: infinitepayHandle(),
    items: [{ description: input.description, price: input.amountCents, quantity: 1 }],
    order_nsu: input.orderNsu,
    redirect_url: input.redirectUrl,
    webhook_url: input.webhookUrl,
    ...(customer ? { customer } : {}),
    options: {
      single_payment: true,
      valid_until: expiresAt.toISOString(),
      require_delivery_address: false,
      // 0 = taxa do cartão (parcelado) repassada ao pagador; Pix é grátis.
      assured_installments: 0,
    },
  });
  let { status, data } = await requestLink(customerPayload(input.customer));
  // tax_id não é campo documentado: se o provedor recusar a requisição
  // (4xx, nenhum link criado), tenta de novo sem o documento para a
  // cobrança nunca quebrar por causa do pré-preenchimento.
  if (status >= 400 && status < 500 && normalizeTaxId(input.customer?.tax_id)) {
    ({ status, data } = await requestLink(customerPayload(input.customer, false)));
  }
  if (status < 200 || status >= 300) throw providerError(status, data);
  // Doc: campo `url`. Aceita checkout_url/link defensivamente.
  const url = [data.url, data.checkout_url, data.link]
    .find((v): v is string => typeof v === 'string' && /^https:\/\//.test(v));
  if (!url) {
    throw new ApiError(502, 'payment_provider_error',
      'InfinitePay: link de pagamento não retornado.');
  }
  return { checkout_url: url, expires_at: expiresAt.toISOString() };
}

export interface PaymentCheck {
  success: boolean;
  paid: boolean;
  /** Valor original do link, em centavos. */
  amount: number | null;
  /** Valor efetivamente pago (pode ser maior: taxa do cartão repassada). */
  paid_amount: number | null;
  installments: number | null;
  capture_method: string | null;
}

const numOrNull = (v: unknown): number | null =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

function normalizeCheck(data: Record<string, unknown>): PaymentCheck {
  return {
    success: data.success === true,
    paid: data.paid === true,
    amount: numOrNull(data.amount),
    paid_amount: numOrNull(data.paid_amount),
    installments: numOrNull(data.installments),
    capture_method: typeof data.capture_method === 'string' && data.capture_method.trim()
      ? data.capture_method.trim().toLowerCase() : null,
  };
}

/** payment_check cru (status HTTP preservado p/ o teste de conexão do Admin). */
export async function paymentCheckRaw(input: {
  order_nsu: string; transaction_nsu: string; slug: string;
}): Promise<{ status: number; check: PaymentCheck; data: Record<string, unknown> }> {
  const { status, data } = await infinitepayRequest('/payment_check', {
    handle: infinitepayHandle(),
    order_nsu: input.order_nsu,
    transaction_nsu: input.transaction_nsu,
    slug: input.slug,
  });
  return { status, check: normalizeCheck(data), data };
}

/** Confirmação autoritativa do pagamento. Erro do provedor = 502 (retry). */
export async function paymentCheck(input: {
  order_nsu: string; transaction_nsu: string; slug: string;
}): Promise<PaymentCheck> {
  const { status, check, data } = await paymentCheckRaw(input);
  if (status < 200 || status >= 300) {
    throw providerError(status, data);
  }
  return check;
}

export type CheckVerdict =
  | { ok: true }
  | { ok: false; reason: 'check_failed' | 'not_paid' | 'amount_mismatch' | 'paid_amount_below' };

/**
 * Só credita/ativa com paid=true, amount == esperado e paid_amount >=
 * esperado. paid_amount maior é normal (parcelado com taxa repassada).
 */
export function validatePaymentCheck(check: PaymentCheck, expectedCents: number): CheckVerdict {
  if (!check.success) return { ok: false, reason: 'check_failed' };
  if (!check.paid) return { ok: false, reason: 'not_paid' };
  if (check.amount == null || check.amount !== expectedCents) {
    return { ok: false, reason: 'amount_mismatch' };
  }
  const paidAmount = check.paid_amount ?? check.amount;
  if (paidAmount < expectedCents) return { ok: false, reason: 'paid_amount_below' };
  return { ok: true };
}

/** capture_method do provedor → method interno (pix/credit_card), se conhecido. */
export function captureMethodToMethod(captureMethod: string | null | undefined): 'pix' | 'credit_card' | null {
  const v = (captureMethod ?? '').trim().toLowerCase().replace(/-/g, '_');
  if (v === 'pix') return 'pix';
  if (v === 'credit_card' || v === 'card' || v === 'creditcard') return 'credit_card';
  return null;
}

/**
 * URL pública do webhook. PUBLIC_BASE_URL é a fonte certa em produção;
 * sem ela, o chamador pode passar a base derivada da requisição
 * (derivePublicBaseUrl) — nunca um host qualquer vindo do corpo.
 */
export function infinitepayWebhookUrl(publicBaseUrl?: string | null): string {
  const base = (publicBaseUrl ?? config.publicBaseUrl)?.replace(/\/+$/, '');
  if (!base) {
    throw new ApiError(503, 'integration_not_configured',
      'PUBLIC_BASE_URL não configurada no servidor: sem ela o webhook da InfinitePay não tem para onde voltar.');
  }
  return `${base}/webhooks/infinitepay`;
}

/**
 * Deriva a base pública da requisição de forma conservadora: host válido
 * e https (http só em localhost, para desenvolvimento). Retorna undefined
 * quando não dá para confiar — aí quem chama responde 503 honesto.
 */
export function derivePublicBaseUrl(
  hostname: string | undefined, protocol: string | undefined,
): string | undefined {
  if (!hostname || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(hostname)) return undefined;
  const host = hostname.toLowerCase();
  const isLocal = host === 'localhost' || host.startsWith('localhost:')
    || host === '127.0.0.1' || host.startsWith('127.0.0.1:');
  if (protocol === 'https') return `https://${host}`;
  if (protocol === 'http' && isLocal) return `http://${host}`;
  return undefined;
}
