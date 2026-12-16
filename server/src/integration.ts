import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Integração com sistemas de pedidos do lojista — regras puras.
 * Base genérica: qualquer PDV/sistema de pedidos chama a API com a
 * chave do lojista. Nota fiscal entra pelo XML ou chave que o lojista
 * já tem; NÃO há consulta à SEFAZ (exigiria certificado do lojista).
 */

export function generateIntegrationKey(): string {
  return `go_live_${randomBytes(24).toString('base64url')}`;
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

export function hashIntegrationKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function keyPrefix(key: string): string {
  return key.slice(0, 12);
}

/** Compara a chave enviada com o hash guardado, sem vazar tempo. */
export function integrationKeyMatches(key: string, storedHash: string | null | undefined): boolean {
  if (!key || !storedHash) return false;
  const a = Buffer.from(hashIntegrationKey(key));
  const b = Buffer.from(storedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Assinatura do webhook de status: HMAC-SHA256 do corpo cru. */
export function signWebhook(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export function verifyWebhookSignature(secret: string, body: string, signature: string): boolean {
  const expected = signWebhook(secret, body);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Status da entrega -> evento avisado ao sistema do lojista. */
export const WEBHOOK_EVENTS: Record<string, string> = {
  searching: 'delivery.searching',
  no_courier: 'delivery.no_courier',
  courier_assigned: 'delivery.accepted',
  arrived_pickup: 'delivery.courier_at_pickup',
  picked_up: 'delivery.picked_up',
  arrived_dropoff: 'delivery.courier_at_dropoff',
  delivered: 'delivery.delivered',
  returning: 'delivery.returning',
  returned: 'delivery.returned',
  cancelled: 'delivery.cancelled',
};

export function webhookEventForStatus(status: string): string | null {
  return WEBHOOK_EVENTS[status] ?? null;
}

// ---------------------------------------------------------------- nota

export interface InvoiceData {
  source: 'nfe_xml' | 'nfce_xml' | 'access_key';
  invoice_number: string | null;
  invoice_key: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  address: string | null;
  number: string | null;
  complement: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
  total_cents: number | null;
  items: Array<{ name: string; quantity: number; total_cents: number | null }>;
  items_summary: string | null;
}

function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  if (!m) return null;
  const v = m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .trim();
  return v || null;
}

function section(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}

function moneyToCents(v: string | null): number | null {
  if (!v) return null;
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function onlyDigits(v: string | null): string | null {
  const d = (v ?? '').replace(/\D/g, '');
  return d || null;
}

/** Dígito verificador (módulo 11) da chave de acesso de 44 dígitos. */
export function validAccessKey(key: string): boolean {
  const k = (key ?? '').replace(/\D/g, '');
  if (!/^\d{44}$/.test(k)) return false;
  let sum = 0;
  let weight = 2;
  for (let i = 42; i >= 0; i--) {
    sum += Number(k[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  const dv = rest === 0 || rest === 1 ? 0 : 11 - rest;
  return dv === Number(k[43]);
}

/**
 * Só a chave de acesso (sem XML): dá para extrair modelo e número da
 * nota, mas NÃO destinatário/endereço/valor — isso só existe no XML
 * (ou consultando a SEFAZ com certificado, fora do escopo). O pedido
 * nasce aguardando o lojista completar o endereço.
 */
export function parseAccessKey(key: string): InvoiceData {
  const k = (key ?? '').replace(/\D/g, '');
  const model = k.slice(20, 22);
  const number = String(Number(k.slice(25, 34)) || '') || null;
  return {
    source: 'access_key',
    invoice_number: number,
    invoice_key: /^\d{44}$/.test(k) ? k : null,
    customer_name: null,
    customer_phone: null,
    address: null, number: null, complement: null, district: null,
    city: null, state: null,
    total_cents: null,
    items: [],
    items_summary: model === '65' ? 'NFC-e (só a chave — complete o endereço)' : 'NF-e (só a chave — complete o endereço)',
  };
}

/** Extrai destinatário, endereço, valor e itens do XML da NF-e/NFC-e. */
export function parseInvoiceXml(xml: string): InvoiceData | null {
  if (!xml || !/<(nfeProc|NFe|infNFe)[\s>]/i.test(xml)) return null;
  const ide = section(xml, 'ide');
  const model = tag(ide, 'mod');
  const dest = section(xml, 'dest');
  const ender = section(dest, 'enderDest');
  const total = section(xml, 'ICMSTot');
  const idMatch = xml.match(/<infNFe[^>]*\bId="NFe(\d{44})"/i);
  const invoiceKey = idMatch?.[1] ?? onlyDigits(tag(xml, 'chNFe'));

  const items: InvoiceData['items'] = [];
  const detRe = /<det(?:\s[^>]*)?>([\s\S]*?)<\/det>/gi;
  let dm: RegExpExecArray | null;
  while ((dm = detRe.exec(xml)) !== null && items.length < 100) {
    const prod = section(dm[1], 'prod');
    const name = tag(prod, 'xProd');
    if (!name) continue;
    const qty = Number((tag(prod, 'qCom') ?? '1').replace(',', '.'));
    items.push({
      name: name.slice(0, 200),
      quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
      total_cents: moneyToCents(tag(prod, 'vProd')),
    });
  }

  const phone = onlyDigits(tag(ender, 'fone'));
  return {
    source: model === '65' ? 'nfce_xml' : 'nfe_xml',
    invoice_number: tag(ide, 'nNF'),
    invoice_key: invoiceKey && /^\d{44}$/.test(invoiceKey) ? invoiceKey : null,
    customer_name: tag(dest, 'xNome'),
    customer_phone: phone && /^\d{10,13}$/.test(phone) ? phone : null,
    address: tag(ender, 'xLgr'),
    number: tag(ender, 'nro'),
    complement: tag(ender, 'xCpl'),
    district: tag(ender, 'xBairro'),
    city: tag(ender, 'xMun'),
    state: tag(ender, 'UF')?.toUpperCase() ?? null,
    total_cents: moneyToCents(tag(total, 'vNF')),
    items,
    items_summary: items.length
      ? items.map((i) => `${i.quantity}x ${i.name}`).join('; ').slice(0, 500)
      : null,
  };
}
