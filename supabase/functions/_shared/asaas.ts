// Cliente Asaas (API v3). Documentação: https://docs.asaas.com
// Sandbox: https://api-sandbox.asaas.com/v3 · Produção: https://api.asaas.com/v3
import { env, HttpError, requireEnv } from './http.ts';

export type AsaasEnv = 'sandbox' | 'production';

export function asaasEnvironment(): AsaasEnv {
  return env('ASAAS_ENVIRONMENT') === 'production' ? 'production' : 'sandbox';
}

export function asaasConfigured(): boolean {
  return !!env('ASAAS_API_KEY') && !!env('ASAAS_WEBHOOK_TOKEN');
}

function baseUrl(): string {
  return asaasEnvironment() === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
}

export async function asaas<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  requireEnv(['ASAAS_API_KEY', 'ASAAS_WEBHOOK_TOKEN'], 'Pagamentos (Asaas)');
  const res = await fetch(baseUrl() + path, {
    method: init.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'GO-Delivery',
      access_token: env('ASAAS_API_KEY')!,
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const desc = data?.errors?.[0]?.description ?? `HTTP ${res.status}`;
    throw new HttpError(502, 'payment_provider_error', `Asaas: ${desc}`);
  }
  return data as T;
}

export function centsToValue(cents: number): number {
  return Math.round(cents) / 100;
}

export function todayInBrazil(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}
