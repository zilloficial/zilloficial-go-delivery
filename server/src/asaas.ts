import { asaasEnvironment, env } from './config';
import { ApiError } from './errors';

/** Cliente Asaas (API v3) — portado de supabase/functions/_shared/asaas.ts.
 *  Sandbox: https://api-sandbox.asaas.com/v3 · Produção: https://api.asaas.com/v3 */
function baseUrl(): string {
  return asaasEnvironment() === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
}

export async function asaas<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const key = env('ASAAS_API_KEY');
  if (!key) {
    throw new ApiError(503, 'integration_not_configured', 'Pagamentos (Asaas) indisponível: configure ASAAS_API_KEY');
  }
  const res = await fetch(baseUrl() + path, {
    method: init.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'GO-Delivery',
      access_token: key,
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    // Sem timeout, um gateway travado segura requisição/worker de dinheiro.
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data: { errors?: Array<{ description?: string }> } = {};
  if (text) {
    try {
      data = JSON.parse(text) as typeof data;
    } catch {
      throw new ApiError(502, 'payment_provider_error', `Asaas: resposta inválida (HTTP ${res.status})`);
    }
  }
  if (!res.ok) {
    const raw = String(data?.errors?.[0]?.description ?? `HTTP ${res.status}`);
    const desc = raw.slice(0, 200).replace(/\d[\d.\-/ ]{9,}\d/g, '[oculto]');
    throw new ApiError(502, 'payment_provider_error', `Asaas: ${desc}`);
  }
  return data as T;
}

export function centsToValue(cents: number): number {
  return Math.round(cents) / 100;
}

export function todayInBrazil(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}
