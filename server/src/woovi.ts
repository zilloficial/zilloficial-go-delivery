import crypto from 'node:crypto';
import { env, wooviEnabled, wooviKeyConfigured } from './config';
import { onlyDigits } from './cpf';
import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';
import { getMonetizationConfig, type MonetizationConfig } from './monetization';
import { cycleBoundaries } from './payouts';

/**
 * Woovi — fluxo completo do dono (2026-12-16), DESLIGADO por padrão.
 *
 * Modelo: a Woovi recebe a recarga do lojista (provedor selecionável no
 * Admin; padrão InfinitePay) e o dinheiro fica na conta principal. Ao
 * FINALIZAR a corrida (entregue ou devolvida à loja), a GOLEVA credita
 * 100% do frete na subconta do motoboy — credit pós-entrega, NÃO split
 * na cobrança, porque na recarga o motoboy ainda não é conhecido. O
 * valor aparece na hora; o saque sai no fechamento semanal automático
 * e/ou quando o motoboy tocar Sacar, conforme o modo configurado no
 * Admin. A Woovi NÃO tem repasse automático nativo de subconta: quem
 * automatiza é a GOLEVA chamando POST /subaccount/{id}/withdraw. A
 * mensalidade do motoboy continua na InfinitePay, sem mexer.
 *
 * Fatos conferidos (conta real + doc oficial developers.woovi.com):
 *  - AppID cru no header Authorization (sem Bearer); valores em centavos.
 *  - POST /api/v1/subaccount {name, pixKey, pixKeyType} cria a subconta
 *    (chave = CPF do próprio motoboy); GET lista; lista vazia é HTTP 400
 *    "Não foram encontradas subcontas para esta empresa".
 *  - POST /api/v1/charge {correlationID, value, comment, customer,
 *    expiresIn} -> {charge:{status, brCode, qrCodeImage,
 *    paymentLinkUrl, expiresDate}}; DELETE /api/v1/charge/{id} cancela.
 *    Webhooks OPENPIX:CHARGE_COMPLETED / CHARGE_EXPIRED com assinatura
 *    RSA-SHA256 em x-webhook-signature sobre o corpo cru.
 *  - POST /subaccount/{id}/credit|debit {value, description} NÃO tem
 *    idempotência: description única por entrega e, antes de repetir
 *    chamada incerta, conferir GET /subaccount/{id}/statement.
 *  - POST /subaccount/{id}/withdraw saca para a chave da subconta;
 *    falha pode vir depois no webhook OPENPIX:MOVEMENT_FAILED e chave
 *    inválida marca withdrawBlocked. Taxa vista no plano: R$ 1/saque.
 *  - A borda da Woovi recusa assinatura padrão de cliente (Cloudflare
 *    1010 no teste com Python); por isso o User-Agent honesto abaixo.
 *
 * Travas: sem WOOVI_ENABLED=true + WOOVI_APP_ID no servidor nenhuma
 * chamada sai; recarga só vai para a Woovi com o provedor selecionado
 * pelo Admin. Falha na Woovi nunca bloqueia cadastro, aprovação ou
 * entrega — fica pendente com retry/backoff e alerta no Admin. Um
 * valor ou está na subconta ou na fila manual, nunca nos dois.
 *
 * Não confirmado sem conta real (isolado neste cliente, conferir no
 * primeiro teste pequeno): formato exato dos itens do extrato da
 * subconta, campo da taxa na resposta do saque e se o withdraw aceita
 * correlationID no corpo. O parsing abaixo é defensivo nesses pontos.
 */

const BASE_URL = 'https://api.woovi.com';
const TIMEOUT_MS = 15_000;
const STALE_PROCESSING_MINUTES = 15;

export type WooviSubaccountStatus =
  | 'pendente' | 'processando' | 'ativa' | 'erro' | 'revisao' | 'desativada';

export interface WooviStatus {
  enabled: boolean;
  key_configured: boolean;
  webhook_configured: boolean;
}

export function wooviStatus(): WooviStatus {
  return {
    enabled: wooviEnabled(), key_configured: wooviKeyConfigured(),
    webhook_configured: !!env('WOOVI_WEBHOOK_PUBLIC_KEY_BASE64'),
  };
}

/** Backoff do retry automático: 5, 10, 20... min, teto de 6 h. */
export function wooviBackoffMs(attempts: number): number {
  const minutes = Math.min(5 * 2 ** Math.max(0, attempts - 1), 360);
  return minutes * 60_000;
}

/** Erro resumido e seguro: sem AppID, sem CPF inteiro, tamanho limitado. */
export function sanitizeWooviError(raw: string): string {
  let text = raw.trim().slice(0, 300);
  const key = env('WOOVI_APP_ID');
  if (key && text.includes(key)) text = text.split(key).join('[oculto]');
  text = text.replace(/\d{11,14}/g, (digits) => `${digits.slice(0, 3)}***`);
  return text.slice(0, 200) || 'erro_sem_detalhe';
}

interface ProviderResponse {
  status: number;
  data: Record<string, unknown>;
}

class WooviNetworkError extends Error {}

async function wooviRequest(
  method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown,
): Promise<ProviderResponse> {
  const key = env('WOOVI_APP_ID');
  if (!key) throw new WooviNetworkError('integracao_sem_chave');
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        // Identificação honesta do cliente; a borda da Woovi recusou a
        // assinatura padrão de biblioteca no teste de 2026-12-16.
        'User-Agent': 'GO-Delivery/1.3 (woovi)',
        Authorization: key,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Rede fora/timeout: resposta incerta. Quem chama trata como
    // pendente e, antes de repetir a criação, consulta a lista.
    throw new WooviNetworkError('woovi_indisponivel');
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object') {
        data = Array.isArray(parsed) ? { items: parsed } : parsed as Record<string, unknown>;
      }
    } catch {
      if (res.ok) throw new WooviNetworkError('woovi_resposta_invalida');
    }
  }
  return { status: res.status, data };
}

function providerErrorText(data: Record<string, unknown>, status: number): string {
  const raw = [data.error, data.message, data.description]
    .find((v): v is string => typeof v === 'string' && v.trim() !== '');
  return sanitizeWooviError(raw ?? `HTTP ${status}`);
}

function isAlreadyExists(text: string): boolean {
  return /já existe|ja existe|already exists|duplicate|duplicad/i.test(text);
}

interface ListedSubaccount { name?: string; pixKey?: string }

function listedSubaccounts(data: Record<string, unknown>): ListedSubaccount[] {
  for (const key of ['items', 'subaccounts', 'subAccounts', 'data', 'results']) {
    const value = data[key];
    if (Array.isArray(value)) {
      return value.filter((v): v is ListedSubaccount => !!v && typeof v === 'object');
    }
  }
  return [];
}

/** A chave já tem subconta na Woovi? Lista vazia (400) conta como não. */
async function wooviHasSubaccount(pixKey: string): Promise<boolean> {
  const { status, data } = await wooviRequest('GET', '/api/v1/subaccount');
  if (status === 400 && /Não foram encontradas subcontas/i.test(providerErrorText(data, status))) {
    return false;
  }
  if (status < 200 || status >= 300) {
    throw new WooviNetworkError(providerErrorText(data, status));
  }
  return listedSubaccounts(data).some((s) => onlyDigits(String(s.pixKey ?? '')) === pixKey);
}

interface CourierPixRow {
  courier_id: string;
  full_name: string;
  approval_status: string;
  is_test_account: boolean;
  pix_key: string | null;
  sub_status: WooviSubaccountStatus | null;
  sub_pix_key: string | null;
}

const COURIER_PIX_SQL = `
  select c.id as courier_id, p.full_name, c.approval_status, p.is_test_account, c.pix_key,
         s.status as sub_status, s.pix_key as sub_pix_key
    from public.couriers c
    join public.profiles p on p.id = c.id and p.deleted_at is null
    left join public.courier_woovi_subaccounts s on s.courier_id = c.id`;

export function wooviSubaccountName(fullName: string): string {
  return `GO Delivery - ${fullName.trim()}`.slice(0, 120);
}

/**
 * Garante a linha de estado do motoboy aprovado com Pix ativo. Não chama
 * a Woovi: só grava 'pendente' (ou 'revisao' se a chave mudou depois de
 * uma subconta já vinculada). Seguro para chamar nos gatilhos de Pix
 * ativo/aprovação mesmo com a integração desligada.
 */
export async function ensureWooviSubaccountRow(
  db: Db, courierId: string,
): Promise<WooviSubaccountStatus | null> {
  const row = await one<CourierPixRow>(db, `${COURIER_PIX_SQL} where c.id = $1`, [courierId]);
  if (!row || (row.approval_status !== 'approved' && !row.is_test_account) || !row.pix_key) return row?.sub_status ?? null;
  const pixKey = onlyDigits(row.pix_key);
  if (!row.sub_status) {
    await query(db,
      `insert into public.courier_woovi_subaccounts (courier_id, status, pix_key, subaccount_name)
       values ($1, 'pendente', $2, $3)
       on conflict (courier_id) do nothing`,
      [courierId, pixKey, wooviSubaccountName(row.full_name)]);
    return 'pendente';
  }
  if (row.sub_pix_key && onlyDigits(row.sub_pix_key) !== pixKey && row.sub_status !== 'revisao') {
    // Chave trocada pelo Admin: a subconta antiga aponta para outra
    // chave. Não reutilizar em silêncio nem criar outra sozinho.
    await query(db,
      `update public.courier_woovi_subaccounts
          set status = 'revisao', next_attempt_at = null,
              last_error = 'Chave Pix alterada: revisar antes de criar nova subconta',
              updated_at = now()
        where courier_id = $1`,
      [courierId]);
    return 'revisao';
  }
  return row.sub_status;
}

export interface ProcessWooviResult {
  enabled: boolean;
  attempted: number;
  created: number;
  linked: number;
  pending: number;
  errors: number;
}

type RunTx = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
const defaultRunTx: RunTx = (fn) => tx(null, fn);

/**
 * Processa subcontas pendentes (worker) ou o backfill/retry do Admin
 * (includeReview também pega 'revisao' e ignora o next_attempt_at).
 * Cada motoboy é reivindicado com trava otimista, igual aos estornos.
 */
export async function processWooviSubaccounts(
  opts: { limit?: number; includeReview?: boolean; courierId?: string } = {},
  runTx: RunTx = defaultRunTx,
): Promise<ProcessWooviResult> {
  const result: ProcessWooviResult = {
    enabled: wooviEnabled(), attempted: 0, created: 0, linked: 0, pending: 0, errors: 0,
  };
  if (!result.enabled) return result;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  // 'erro' (chave inválida, escopo) não retenta sozinho no worker:
  // só pelo botão do Admin (includeReview). 'pendente' com backoff
  // continua automático.
  const statuses = opts.includeReview
    ? ['pendente', 'erro', 'revisao']
    : ['pendente'];

  // Processando antigo: o processo pode ter morrido depois de a Woovi
  // aceitar. Volta para pendente; a consulta à lista antes de criar
  // evita duplicar se a criação tinha dado certo.
  await runTx((db) => query(db,
    `update public.courier_woovi_subaccounts
        set status = 'pendente', next_attempt_at = now(), updated_at = now()
      where status = 'processando'
        and last_attempt_at < now() - ($1 || ' minutes')::interval`,
    [String(STALE_PROCESSING_MINUTES)]));

  const candidates = await runTx((db) => query<CourierPixRow & { attempts: number }>(db,
    `${COURIER_PIX_SQL}
      where c.approval_status = 'approved' and c.pix_key is not null
        and s.status = any($1::text[])
        and ($2::boolean or s.next_attempt_at is null or s.next_attempt_at <= now())
        and ($3::uuid is null or c.id = $3)
      order by s.created_at
      limit $4`,
    [statuses, !!opts.includeReview, opts.courierId ?? null, limit]));

  for (const candidate of candidates) {
    const pixKey = onlyDigits(candidate.pix_key ?? '');
    // Trava otimista + contagem da tentativa. Em 'revisao' o Admin já
    // confirmou: a linha passa a apontar para a chave atual.
    const claimed = await runTx((db) => one<{ attempts: number }>(db,
      `update public.courier_woovi_subaccounts
          set status = 'processando', pix_key = $2, subaccount_name = $3,
              attempts = attempts + 1, last_attempt_at = now(), updated_at = now()
        where courier_id = $1 and status = any($4::text[])
        returning attempts`,
      [candidate.courier_id, pixKey, wooviSubaccountName(candidate.full_name), statuses]));
    if (!claimed) continue;
    result.attempted += 1;

    const finish = async (
      status: WooviSubaccountStatus, error: string | null, nextAttemptAt: Date | null,
    ) => runTx((db) => query(db,
      `update public.courier_woovi_subaccounts
          set status = $2, last_error = $3, next_attempt_at = $4,
              woovi_created_at = case when $2 = 'ativa'
                then coalesce(woovi_created_at, now()) else woovi_created_at end,
              updated_at = now()
        where courier_id = $1 and status = 'processando'`,
      [candidate.courier_id, status, error, nextAttemptAt?.toISOString() ?? null]));

    try {
      if (await wooviHasSubaccount(pixKey)) {
        await finish('ativa', null, null);
        result.linked += 1;
        continue;
      }
      const { status, data } = await wooviRequest('POST', '/api/v1/subaccount', {
        name: wooviSubaccountName(candidate.full_name),
        pixKey,
        pixKeyType: 'CPF',
      });
      if (status >= 200 && status < 300) {
        await finish('ativa', null, null);
        result.created += 1;
        continue;
      }
      const error = providerErrorText(data, status);
      if (isAlreadyExists(error)) {
        await finish('ativa', null, null);
        result.linked += 1;
      } else if (status >= 500 || status === 429) {
        await finish('pendente', error, new Date(Date.now() + wooviBackoffMs(claimed.attempts)));
        result.pending += 1;
      } else {
        // Chave inválida, escopo, credencial: retry automático não
        // resolve; fica 'erro' para o Admin corrigir e tentar de novo.
        await finish('erro', error, null);
        result.errors += 1;
      }
    } catch (e) {
      const error = sanitizeWooviError(e instanceof Error ? e.message : 'woovi_indisponivel');
      await finish('pendente', error, new Date(Date.now() + wooviBackoffMs(claimed.attempts)));
      result.pending += 1;
    }
  }
  return result;
}

/**
 * Backfill do Admin: garante a linha de todo motoboy aprovado com Pix
 * ativo e processa pendentes/erros/revisões. Idempotente: quem já está
 * 'ativa' não é chamado de novo.
 */
export async function backfillWooviSubaccounts(
  runTx: RunTx = defaultRunTx,
  opts: { includeReview?: boolean } = {},
): Promise<ProcessWooviResult & { eligible: number }> {
  const eligible = await runTx(async (db) => {
    const rows = await query<{ courier_id: string }>(db,
      `select c.id as courier_id from public.couriers c
         join public.profiles p on p.id = c.id and p.deleted_at is null
        where c.approval_status = 'approved' and c.pix_key is not null
        limit 2000`);
    for (const row of rows) await ensureWooviSubaccountRow(db, row.courier_id);
    return rows.length;
  });
  const processed = await processWooviSubaccounts(
    { limit: 200, includeReview: opts.includeReview ?? true }, runTx);
  return { ...processed, eligible };
}

export interface WooviAdminView extends WooviStatus {
  recharge_provider: 'infinitepay' | 'woovi';
  withdraw_mode: 'weekly' | 'anytime' | 'both';
  withdraw_fee_policy: 'platform' | 'courier' | 'one_free_weekly';
  withdraw_fee_cents: number;
  withdraw_min_cents: number;
  counts: {
    eligible: number; ativa: number; pendente: number;
    erro: number; revisao: number; sem_subconta: number;
    creditos_pendentes: number; creditos_erro: number;
    creditos_pendentes_cents: number;
    saques_pendentes: number; saques_erro: number;
    saques_ciclo_cents: number; divida_cents: number;
  };
  /** Quantos o botão de criar/retry vai tentar (contagem antes). */
  actionable: number;
  /** Subcontas em erro/revisão com o motivo (sem CPF/chave). */
  subcontas_erro: Array<{
    courier_name: string; status: string;
    last_error: string | null; updated_at: string | null;
  }>;
  /** Última falha ao registrar saque do motoboy (antes de criar a linha). */
  ultimo_erro_registro_saque: {
    courier_name: string; erro: string; created_at: string | null;
  } | null;
  /** Últimos saques: bruto, taxa e líquido. */
  saques_recentes: Array<{
    id: string; kind: string; courier_name: string; status: string;
    bruto_cents: number; taxa_cents: number | null; liquido_cents: number;
    created_at: string | null; paid_at: string | null; last_error: string | null;
  }>;
}

/** Card do Admin em Repasses: poucos números, nenhum segredo/chave. */
export async function wooviAdminView(db: Db): Promise<WooviAdminView> {
  const cfg = await getMonetizationConfig(db).catch(() => null);
  const row = await one<Record<string, number>>(db, `
    select
      count(*) filter (where c.approval_status = 'approved' and c.pix_key is not null)::int as eligible,
      count(*) filter (where s.status = 'ativa')::int as ativa,
      count(*) filter (where s.status in ('pendente', 'processando'))::int as pendente,
      count(*) filter (where s.status = 'erro')::int as erro,
      count(*) filter (where s.status = 'revisao')::int as revisao,
      count(*) filter (where c.approval_status = 'approved' and c.pix_key is not null
                         and s.courier_id is null)::int as sem_subconta
      from public.couriers c
      join public.profiles p on p.id = c.id and p.deleted_at is null
      left join public.courier_woovi_subaccounts s on s.courier_id = c.id`);
  const money = await one<Record<string, number>>(db, `
    select
      (select count(*)::int from public.woovi_delivery_credits
        where status in ('pendente', 'processando')) as creditos_pendentes,
      (select count(*)::int from public.woovi_delivery_credits
        where status = 'erro') as creditos_erro,
      (select coalesce(sum(amount_cents), 0)::bigint from public.woovi_delivery_credits
        where status in ('pendente', 'processando', 'erro')) as creditos_pendentes_cents,
      (select count(*)::int from public.woovi_withdrawals
        where status in ('pendente', 'processando')) as saques_pendentes,
      (select count(*)::int from public.woovi_withdrawals
        where status = 'erro') as saques_erro,
      (select coalesce(sum(woovi_amount_cents), 0)::bigint from public.payouts
        where status = 'scheduled' and woovi_amount_cents > 0) as saques_ciclo_cents,
      (select coalesce(sum(amount_cents), 0)::bigint from public.woovi_delivery_credits
        where status = 'divida') as divida_cents`);
  const n = (v: unknown) => Number(v ?? 0);
  const counts = {
    eligible: n(row?.eligible), ativa: n(row?.ativa), pendente: n(row?.pendente),
    erro: n(row?.erro), revisao: n(row?.revisao), sem_subconta: n(row?.sem_subconta),
    creditos_pendentes: n(money?.creditos_pendentes),
    creditos_erro: n(money?.creditos_erro),
    creditos_pendentes_cents: n(money?.creditos_pendentes_cents),
    saques_pendentes: n(money?.saques_pendentes),
    saques_erro: n(money?.saques_erro),
    saques_ciclo_cents: n(money?.saques_ciclo_cents),
    divida_cents: n(money?.divida_cents),
  };
  const subErros = await query<Record<string, unknown>>(db, `
    select p.full_name as courier_name, s.status, s.last_error, s.updated_at
      from public.courier_woovi_subaccounts s
      join public.profiles p on p.id = s.courier_id
     where s.status in ('erro', 'revisao')
     order by s.updated_at desc limit 20`);
  const recentes = await query<Record<string, unknown>>(db, `
    select w.id, w.kind, p.full_name as courier_name, w.status,
           w.amount_cents, w.fee_cents, w.created_at, w.paid_at, w.last_error
      from public.woovi_withdrawals w
      join public.profiles p on p.id = w.courier_id
     order by w.created_at desc limit 20`);
  const registroErro = await one<Record<string, unknown>>(db, `
    select p.full_name as courier_name, a.data->>'erro' as erro, a.created_at
      from public.audit_logs a
      left join public.profiles p on p.id = a.actor_id
     where a.action = 'woovi.withdraw_request_failed'
     order by a.created_at desc limit 1`).catch(() => null);
  return {
    ...wooviStatus(),
    ultimo_erro_registro_saque: registroErro?.erro ? {
      courier_name: String(registroErro.courier_name ?? ''),
      erro: sanitizeWooviError(String(registroErro.erro)),
      created_at: registroErro.created_at instanceof Date
        ? registroErro.created_at.toISOString()
        : typeof registroErro.created_at === 'string' ? registroErro.created_at : null,
    } : null,
    saques_recentes: recentes.map((r) => {
      const bruto = Number(r.amount_cents);
      const taxa = r.fee_cents == null ? null : Number(r.fee_cents);
      return {
        id: String(r.id), kind: String(r.kind),
        courier_name: String(r.courier_name ?? ''), status: String(r.status),
        bruto_cents: bruto, taxa_cents: taxa,
        liquido_cents: bruto - (taxa ?? 0),
        created_at: r.created_at instanceof Date ? r.created_at.toISOString()
          : typeof r.created_at === 'string' ? r.created_at : null,
        paid_at: r.paid_at instanceof Date ? r.paid_at.toISOString()
          : typeof r.paid_at === 'string' ? r.paid_at : null,
        last_error: (r.last_error as string | null) ?? null,
      };
    }),
    subcontas_erro: subErros.map((r) => ({
      courier_name: String(r.courier_name ?? ''),
      status: String(r.status),
      last_error: r.last_error
        ? sanitizeWooviError(String(r.last_error)) : null,
      updated_at: r.updated_at instanceof Date ? r.updated_at.toISOString()
        : typeof r.updated_at === 'string' ? r.updated_at : null,
    })),
    recharge_provider: cfg?.recharge_provider ?? 'infinitepay',
    withdraw_mode: cfg?.woovi_withdraw_mode ?? 'weekly',
    withdraw_fee_policy: cfg?.woovi_withdraw_fee_policy ?? 'courier',
    withdraw_fee_cents: cfg?.woovi_withdraw_fee_cents ?? 100,
    withdraw_min_cents: cfg?.woovi_withdraw_min_cents ?? 15000,
    counts,
    actionable: counts.pendente + counts.erro + counts.revisao + counts.sem_subconta
      + counts.creditos_pendentes + counts.creditos_erro
      + counts.saques_pendentes + counts.saques_erro,
  };
}

/**
 * Ganhos do motoboy: status da própria subconta, valor da semana nela,
 * saldo sacável agora (modo anytime/both), data do fechamento e total
 * já pago. Nunca expõe dado de outro motoboy nem a chave inteira.
 */
export async function courierWooviView(db: Db, courierId: string) {
  const cfg = await getMonetizationConfig(db).catch(() => null);
  const bounds = cycleBoundaries(cfg?.payout_close_weekday ?? 1);
  const row = await one<{ status: WooviSubaccountStatus }>(db,
    'select status from public.courier_woovi_subaccounts where courier_id = $1', [courierId]);
  const sums = await one<Record<string, number>>(db, `
    select
      coalesce(sum(gross_amount_cents) filter (
        where status in ('pendente', 'processando', 'creditado', 'pago')
          and created_at >= $2), 0)::bigint as semana_cents,
      coalesce(sum(amount_cents) filter (
        where status = 'creditado' and payout_id is null and withdrawal_id is null),
        0)::bigint as disponivel_cents,
      (select coalesce(sum(amount_cents), 0)::bigint from public.woovi_withdrawals
        where courier_id = $1 and status = 'pago') as pago_cents
      from public.woovi_delivery_credits where courier_id = $1`,
    [courierId, bounds.cycleStart.toISOString()]);
  const active = await one<{ status: string; amount_cents: number; last_error: string | null }>(db,
    `select status, amount_cents, last_error from public.woovi_withdrawals
      where courier_id = $1 and status in ('pendente', 'processando', 'erro')
      order by created_at desc limit 1`, [courierId]);
  const saques = await query<Record<string, unknown>>(db,
    `select id, kind, status, amount_cents, fee_cents, created_at, paid_at
       from public.woovi_withdrawals where courier_id = $1
      order by created_at desc limit 10`, [courierId]);
  const pix = await one<{ pix_key: string | null }>(db,
    'select pix_key from public.couriers where id = $1', [courierId]);
  const digits = onlyDigits(pix?.pix_key ?? '');
  return {
    ...wooviStatus(),
    recharge_provider: cfg?.recharge_provider ?? 'infinitepay',
    status: row?.status ?? null,
    semana_cents: Number(sums?.semana_cents ?? 0),
    disponivel_cents: Number(sums?.disponivel_cents ?? 0),
    pago_cents: Number(sums?.pago_cents ?? 0),
    next_close_at: bounds.nextClose.toISOString(),
    withdraw_mode: cfg?.woovi_withdraw_mode ?? 'weekly',
    withdraw_min_cents: cfg?.woovi_withdraw_min_cents ?? 15000,
    withdraw_fee_policy: cfg?.woovi_withdraw_fee_policy ?? 'courier',
    withdraw_fee_cents: cfg?.woovi_withdraw_fee_cents ?? 100,
    saque_status: active?.status ?? null,
    saque_amount_cents: active ? Number(active.amount_cents) : null,
    saque_erro: active?.last_error ? sanitizeWooviError(active.last_error) : null,
    ultimos_saques: saques.map((r) => {
      const bruto = Number(r.amount_cents);
      const taxa = r.fee_cents == null ? null : Number(r.fee_cents);
      return {
        id: String(r.id), kind: String(r.kind), status: String(r.status),
        bruto_cents: bruto, taxa_cents: taxa, liquido_cents: bruto - (taxa ?? 0),
        created_at: r.created_at instanceof Date ? r.created_at.toISOString()
          : typeof r.created_at === 'string' ? r.created_at : null,
        paid_at: r.paid_at instanceof Date ? r.paid_at.toISOString()
          : typeof r.paid_at === 'string' ? r.paid_at : null,
      };
    }),
    pix_mascarada: digits.length === 11
      ? `CPF ***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**` : null,
  };
}

// ---------------------------------------------------------------------
// Cobrança Pix da recarga do lojista (POST /api/v1/charge)
// ---------------------------------------------------------------------

export interface WooviChargeResult {
  correlation_id: string;
  status: string;
  br_code: string | null;
  qr_code_image: string | null;
  payment_link_url: string | null;
  expires_at: string | null;
}

/**
 * Cria a cobrança Pix da recarga. correlationID = id da recarga no GO
 * (chave de idempotência da Woovi: repetir com o mesmo id não cria
 * outra cobrança). Sem splits: o motoboy ainda não é conhecido aqui.
 */
export async function createWooviCharge(input: {
  correlationId: string;
  amountCents: number;
  comment: string;
  expiresInSeconds?: number;
  customer?: { name?: string | null; taxId?: string | null; email?: string | null; phone?: string | null };
}): Promise<WooviChargeResult> {
  const customer: Record<string, string> = {};
  if (input.customer?.name) customer.name = input.customer.name.slice(0, 120);
  const taxId = onlyDigits(input.customer?.taxId ?? '');
  if (taxId) customer.taxID = taxId;
  if (input.customer?.email) customer.email = input.customer.email;
  const phone = onlyDigits(input.customer?.phone ?? '');
  if (phone) customer.phone = phone.startsWith('55') ? phone : `55${phone}`;
  const { status, data } = await wooviRequest('POST', '/api/v1/charge', {
    correlationID: input.correlationId,
    value: Math.round(input.amountCents),
    comment: input.comment.slice(0, 140),
    expiresIn: input.expiresInSeconds ?? 3600,
    ...(Object.keys(customer).length ? { customer } : {}),
  });
  const charge = (data.charge ?? {}) as Record<string, unknown>;
  if (status < 200 || status >= 300 || !charge.brCode) {
    throw new ApiError(502, 'payment_provider_error',
      `Woovi não criou a cobrança Pix: ${providerErrorText(data, status)}`);
  }
  return {
    correlation_id: String(charge.correlationID ?? input.correlationId),
    status: String(charge.status ?? 'ACTIVE'),
    br_code: typeof charge.brCode === 'string' ? charge.brCode : null,
    qr_code_image: typeof charge.qrCodeImage === 'string' ? charge.qrCodeImage : null,
    payment_link_url: typeof charge.paymentLinkUrl === 'string' ? charge.paymentLinkUrl : null,
    expires_at: typeof charge.expiresDate === 'string' ? charge.expiresDate : null,
  };
}

/** Cancela cobrança pendente (DELETE /api/v1/charge/{id}). Best-effort. */
export async function deleteWooviCharge(correlationId: string): Promise<boolean> {
  try {
    const { status } = await wooviRequest(
      'DELETE', `/api/v1/charge/${encodeURIComponent(correlationId)}`);
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}

/**
 * Assinatura do webhook: RSA-SHA256 (base64) em x-webhook-signature
 * sobre o corpo cru, com a chave pública da Woovi em
 * WOOVI_WEBHOOK_PUBLIC_KEY_BASE64 (PEM em base64, de
 * GET /api/v1/webhook/public-keys). Sem chave configurada, nada é
 * aceito como autêntico.
 */
export function verifyWooviWebhookSignature(
  rawBody: string, signatureBase64: string | null | undefined,
): boolean {
  const keyB64 = env('WOOVI_WEBHOOK_PUBLIC_KEY_BASE64');
  if (!keyB64 || !signatureBase64) return false;
  try {
    const pem = Buffer.from(keyB64, 'base64').toString('ascii');
    const verify = crypto.createVerify('sha256');
    verify.write(rawBody);
    verify.end();
    return verify.verify(pem, signatureBase64, 'base64');
  } catch {
    return false;
  }
}

export function wooviWebhookConfigured(): boolean {
  return !!env('WOOVI_WEBHOOK_PUBLIC_KEY_BASE64');
}

interface StatementEntry {
  description: string;
  value: number | null;
  correlationId: string | null;
}

/**
 * Extrato da subconta (GET /subaccount/{id}/statement). O formato
 * exato dos itens não foi confirmado sem conta real: aceita array na
 * raiz ou em items/transactions/statement/data, com description e
 * correlationID em qualquer nível raso do item.
 */
async function wooviStatement(pixKey: string): Promise<StatementEntry[]> {
  const { status, data } = await wooviRequest(
    'GET', `/api/v1/subaccount/${encodeURIComponent(pixKey)}/statement`);
  if (status < 200 || status >= 300) {
    throw new WooviNetworkError(providerErrorText(data, status));
  }
  let items: unknown[] = [];
  for (const key of ['items', 'transactions', 'statement', 'data', 'results']) {
    if (Array.isArray(data[key])) { items = data[key] as unknown[]; break; }
  }
  return items
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((item) => ({
      description: String(item.description ?? item.comment ?? ''),
      value: Number.isFinite(Number(item.value)) ? Number(item.value) : null,
      correlationId: typeof item.correlationID === 'string' ? item.correlationID : null,
    }));
}

async function statementHasDescription(pixKey: string, description: string): Promise<boolean> {
  const entries = await wooviStatement(pixKey);
  return entries.some((e) => e.description.includes(description));
}

async function statementHasCorrelation(pixKey: string, correlationId: string): Promise<boolean> {
  const entries = await wooviStatement(pixKey);
  return entries.some((e) => e.correlationId === correlationId
    || e.description.includes(correlationId));
}

// ---------------------------------------------------------------------
// Crédito pós-entrega: 100% do frete na subconta ao finalizar
// ---------------------------------------------------------------------

export function wooviCreditDescription(deliveryId: string): string {
  return `GOLEVA entrega ${deliveryId}`;
}

/** O fluxo Woovi de dinheiro está valendo agora? (flag+chave+provedor) */
export async function wooviFlowActive(db: Db): Promise<boolean> {
  if (!wooviEnabled()) return false;
  const cfg = await getMonetizationConfig(db).catch(() => null);
  return cfg?.recharge_provider === 'woovi';
}

/**
 * Ao finalizar a corrida (entregue ou devolvida à loja, que também paga
 * integral), enfileira o crédito na subconta. Cancelada antes da
 * conclusão não enfileira. Idempotente por entrega; nunca bloqueia a
 * finalização — quem chama dispara o processamento depois, sem travar.
 */
export async function maybeEnqueueWooviCredit(
  db: Db, deliveryId: string,
): Promise<boolean> {
  if (!await wooviFlowActive(db)) return false;
  const delivery = await one<{
    courier_id: string; status: string; courier_payout_cents: number;
    batch_id: string | null; batch_settled_at: string | null;
  }>(db,
    `select courier_id, status, courier_payout_cents, batch_id, batch_settled_at
       from public.deliveries where id = $1`,
    [deliveryId]);
  if (!delivery || !['delivered', 'returned'].includes(delivery.status)) return false;
  // Lote de entregas múltiplas: crédito só no acerto único da última.
  if (delivery.batch_id && !delivery.batch_settled_at) return false;
  const amount = Number(delivery.courier_payout_cents);
  if (!delivery.courier_id || !(amount > 0)) return false;
  await ensureWooviSubaccountRow(db, delivery.courier_id);
  const row = await one(db,
    `insert into public.woovi_delivery_credits
       (delivery_id, courier_id, amount_cents, gross_amount_cents, status, description)
     values ($1, $2, $3, $3, 'pendente', $4)
     on conflict (delivery_id) do nothing returning delivery_id`,
    [deliveryId, delivery.courier_id, amount, wooviCreditDescription(deliveryId)]);
  return !!row;
}

interface CreditRow {
  delivery_id: string;
  courier_id: string;
  amount_cents: number;
  gross_amount_cents?: number;
  status: string;
  description: string;
  attempts: number;
  pix_key: string | null;
  sub_status: string | null;
}

const CREDIT_SQL = `
  select c.delivery_id, c.courier_id, c.amount_cents, c.gross_amount_cents, c.status,
         c.description, c.attempts, s.pix_key, s.status as sub_status
    from public.woovi_delivery_credits c
    left join public.courier_woovi_subaccounts s on s.courier_id = c.courier_id`;

export interface ProcessWooviMoneyResult {
  enabled: boolean;
  attempted: number;
  done: number;
  pending: number;
  errors: number;
}

const emptyMoney = (): ProcessWooviMoneyResult => ({
  enabled: wooviEnabled(), attempted: 0, done: 0, pending: 0, errors: 0,
});

/**
 * Processa créditos pendentes. Saldo insuficiente na conta principal
 * (ex.: créditos antigos da InfinitePay sendo gastos após a virada)
 * fica pendente com backoff e alerta no Admin — a entrega nunca trava.
 * Antes de repetir chamada incerta, confere a description no extrato.
 */
export async function processWooviCredits(
  opts: { limit?: number; deliveryId?: string; force?: boolean } = {},
  runTx: RunTx = defaultRunTx,
): Promise<ProcessWooviMoneyResult> {
  const result = emptyMoney();
  if (!result.enabled) return result;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  await runTx((db) => query(db,
    `update public.woovi_delivery_credits
        set status = 'pendente', next_attempt_at = now(), updated_at = now()
      where status = 'processando'
        and last_attempt_at < now() - ($1 || ' minutes')::interval`,
    [String(STALE_PROCESSING_MINUTES)]));
  const candidates = await runTx((db) => query<CreditRow>(db,
    `${CREDIT_SQL}
      where c.status in ('pendente', 'erro')
        and ($1::boolean or c.next_attempt_at is null or c.next_attempt_at <= now())
        and ($2::uuid is null or c.delivery_id = $2)
      order by c.created_at limit $3`,
    [!!opts.force, opts.deliveryId ?? null, limit]));

  for (const credit of candidates) {
    const claimed = await runTx((db) => one<{ attempts: number }>(db,
      `update public.woovi_delivery_credits
          set status = 'processando', attempts = attempts + 1,
              last_attempt_at = now(), updated_at = now()
        where delivery_id = $1 and status in ('pendente', 'erro')
        returning attempts`,
      [credit.delivery_id]));
    if (!claimed) continue;
    result.attempted += 1;
    const finish = (
      status: string, error: string | null, nextAttemptAt: Date | null,
    ) => runTx((db) => query(db,
      `update public.woovi_delivery_credits
          set status = $2, last_error = $3, next_attempt_at = $4,
              credited_at = case when $2 = 'creditado'
                then coalesce(credited_at, now()) else credited_at end,
              updated_at = now()
        where delivery_id = $1 and status = 'processando'`,
      [credit.delivery_id, status, error, nextAttemptAt?.toISOString() ?? null]));
    const retryAt = () => new Date(Date.now() + wooviBackoffMs(claimed.attempts));

    if (credit.sub_status !== 'ativa' || !credit.pix_key) {
      await finish('pendente', 'subconta_nao_ativa', retryAt());
      result.pending += 1;
      continue;
    }
    try {
      // Tentativa anterior pode ter creditado sem resposta: extrato manda.
      if (claimed.attempts > 1
        && await statementHasDescription(credit.pix_key, credit.description)) {
        await finish('creditado', null, null);
        result.done += 1;
        continue;
      }
      const { status, data } = await wooviRequest(
        'POST', `/api/v1/subaccount/${encodeURIComponent(credit.pix_key)}/credit`,
        { value: Number(credit.gross_amount_cents || credit.amount_cents),
          description: credit.description });
      if (status >= 200 && status < 300) {
        await finish('creditado', null, null);
        result.done += 1;
        continue;
      }
      const error = providerErrorText(data, status);
      if (/saldo insuficiente|not enough balance/i.test(error)
        || status >= 500 || status === 429) {
        await finish('pendente', error, retryAt());
        result.pending += 1;
      } else {
        await finish('erro', error, null);
        result.errors += 1;
      }
    } catch (e) {
      const error = sanitizeWooviError(e instanceof Error ? e.message : 'woovi_indisponivel');
      await finish('pendente', error, retryAt());
      result.pending += 1;
    }
  }
  return result;
}

/**
 * Estorno/chargeback de recarga depois do crédito: debita da subconta
 * o que ainda não foi sacado (FIFO) e o que já saiu vira dívida para
 * conferência manual, sem repetir chamada às cegas. Os créditos do
 * lojista são fungíveis, então a baixa é pelo valor, do mais antigo
 * para o mais novo — declarado para o dono validar.
 */
export async function handleWooviRechargeRefund(
  db: Db, amountCents: number,
): Promise<{ debito_cents: number; divida_cents: number }> {
  let remaining = Math.max(0, Math.round(amountCents));
  let debito = 0;
  const rows = await query<{ delivery_id: string; amount_cents: number; status: string }>(db,
    `select delivery_id, amount_cents, status from public.woovi_delivery_credits
      where status in ('creditado', 'pago')
      order by created_at limit 500`);
  for (const row of rows) {
    if (remaining <= 0) break;
    const amount = Number(row.amount_cents);
    if (amount > remaining) continue;
    remaining -= amount;
    if (row.status === 'creditado') {
      await query(db,
        `update public.woovi_delivery_credits
            set status = 'debito_pendente', payout_id = null, withdrawal_id = null,
                next_attempt_at = now(), last_error = 'Estorno de recarga: debitar da subconta',
                updated_at = now()
          where delivery_id = $1 and status = 'creditado'`,
        [row.delivery_id]);
      debito += amount;
    }
  }
  const divida = remaining;
  if (debito > 0 || divida > 0) {
    await query(db,
      `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
       values (null, 'woovi.refund_debit', 'woovi_delivery_credits', null, $1::jsonb)`,
      [JSON.stringify({ debito_cents: debito, divida_cents: divida })]);
  }
  return { debito_cents: debito, divida_cents: divida };
}

/** Débitos pendentes (estorno/fallback): devolve o valor à conta principal. */
export async function processWooviDebits(
  opts: { limit?: number; force?: boolean } = {},
  runTx: RunTx = defaultRunTx,
): Promise<ProcessWooviMoneyResult> {
  const result = emptyMoney();
  if (!result.enabled) return result;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const candidates = await runTx((db) => query<CreditRow>(db,
    `${CREDIT_SQL}
      where c.status = 'debito_pendente'
        and ($1::boolean or c.next_attempt_at is null or c.next_attempt_at <= now())
      order by c.created_at limit $2`,
    [!!opts.force, limit]));
  for (const credit of candidates) {
    const claimed = await runTx((db) => one<{ attempts: number }>(db,
      `update public.woovi_delivery_credits
          set status = 'processando', attempts = attempts + 1,
              last_attempt_at = now(), updated_at = now()
        where delivery_id = $1 and status = 'debito_pendente'
        returning attempts`,
      [credit.delivery_id]));
    if (!claimed) continue;
    result.attempted += 1;
    const finish = (status: string, error: string | null, nextAttemptAt: Date | null) =>
      runTx((db) => query(db,
        `update public.woovi_delivery_credits
            set status = $2, last_error = $3, next_attempt_at = $4, updated_at = now()
          where delivery_id = $1 and status = 'processando'`,
        [credit.delivery_id, status, error, nextAttemptAt?.toISOString() ?? null]));
    if (!credit.pix_key) {
      await finish('divida', 'subconta_sem_chave', null);
      result.errors += 1;
      continue;
    }
    try {
      const description = `GOLEVA estorno ${credit.delivery_id}`;
      if (claimed.attempts > 1
        && await statementHasDescription(credit.pix_key, description)) {
        await finish('debitado', null, null);
        result.done += 1;
        continue;
      }
      const { status, data } = await wooviRequest(
        'POST', `/api/v1/subaccount/${encodeURIComponent(credit.pix_key)}/debit`,
        { value: Number(credit.amount_cents), description });
      if (status >= 200 && status < 300) {
        await finish('debitado', null, null);
        result.done += 1;
        continue;
      }
      const error = providerErrorText(data, status);
      if (status >= 500 || status === 429) {
        await finish('debito_pendente', error,
          new Date(Date.now() + wooviBackoffMs(claimed.attempts)));
        result.pending += 1;
      } else {
        // Sem saldo na subconta (já sacou): dívida/conferência manual.
        await finish('divida', error, null);
        result.errors += 1;
      }
    } catch (e) {
      const error = sanitizeWooviError(e instanceof Error ? e.message : 'woovi_indisponivel');
      await finish('debito_pendente', error,
        new Date(Date.now() + wooviBackoffMs(claimed.attempts)));
      result.pending += 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------------
// Saque da subconta: fechamento semanal e/ou botão do motoboy
// ---------------------------------------------------------------------

export interface WooviFeeDecision {
  /** Taxa estimada/configurada do saque, em centavos. */
  fee_cents: number;
  /** Quanto sai da subconta para o Pix do motoboy. */
  send_cents: number;
  /** Quem paga a taxa nesta política. */
  payer: 'platform' | 'courier';
}

/**
 * Política de taxa (Admin): padrão do dono (2026-12-16) é descontar
 * R$ 1 do motoboy em TODO saque, nos dois modos; configurável para
 * plataforma pagar ou um grátis por semana. Segundo a ajuda oficial
 * da Woovi, a taxa do saque de subconta é debitada do saldo
 * disponível da conta PRINCIPAL e o valor enviado ao recebedor não é
 * descontado. Por isso, quando o motoboy paga, a GOLEVA saca
 * (bruto - taxa) e depois debita a taxa restante da subconta de volta
 * para a conta principal: o Pix cai exatamente bruto - R$ 1, a
 * plataforma não absorve e ninguém cobra duas vezes. Confirmar no
 * primeiro teste real pequeno (inclusive gratuidade a partir de
 * R$ 500 vista no plano).
 */
export function wooviWithdrawFee(
  cfg: Pick<MonetizationConfig, 'woovi_withdraw_fee_policy' | 'woovi_withdraw_fee_cents'>,
  amountCents: number,
  withdrawsThisWeek: number,
): WooviFeeDecision {
  const fee = Math.max(0, Math.round(cfg.woovi_withdraw_fee_cents));
  const courierPays = cfg.woovi_withdraw_fee_policy === 'courier'
    || (cfg.woovi_withdraw_fee_policy === 'one_free_weekly' && withdrawsThisWeek >= 1);
  if (!courierPays || fee === 0) {
    return { fee_cents: fee, send_cents: amountCents, payer: 'platform' };
  }
  return { fee_cents: fee, send_cents: Math.max(0, amountCents - fee), payer: 'courier' };
}

async function withdrawsThisWeek(db: Db, courierId: string, cfg: MonetizationConfig): Promise<number> {
  const { cycleStart } = cycleBoundaries(cfg.payout_close_weekday);
  const row = await one<{ n: number }>(db,
    `select count(*)::int as n from public.woovi_withdrawals
      where courier_id = $1 and status in ('pendente', 'processando', 'pago')
        and created_at >= $2`,
    [courierId, cycleStart.toISOString()]);
  return Number(row?.n ?? 0);
}

interface WithdrawalRow {
  id: string;
  kind: string;
  payout_id: string | null;
  courier_id: string;
  amount_cents: number;
  correlation_id: string;
  status: string;
  attempts: number;
  pix_key: string | null;
  sub_status: string | null;
}

const WITHDRAWAL_SQL = `
  select w.id, w.kind, w.payout_id, w.courier_id, w.amount_cents,
         w.correlation_id, w.status, w.attempts, s.pix_key, s.status as sub_status
    from public.woovi_withdrawals w
    left join public.courier_woovi_subaccounts s on s.courier_id = w.courier_id`;

/**
 * Garante a linha de saque dos ciclos fechados com parte Woovi cujos
 * créditos já estão todos na subconta. Crédito ainda pendente segura o
 * saque (nunca saca saldo não creditado).
 */
export async function ensureWeeklyWithdrawals(db: Db): Promise<number> {
  // Mínimo atual do Admin: se ele subiu depois do fechamento, a parte
  // Woovi abaixo do mínimo acumula — não cria saque abaixo dele.
  const cfg = await getMonetizationConfig(db).catch(() => null);
  const minCents = cfg?.woovi_withdraw_min_cents ?? 15000;
  const payouts = await query<{ id: string; courier_id: string; woovi_amount_cents: number }>(db,
    `select p.id, p.courier_id, p.woovi_amount_cents from public.payouts p
      where p.status = 'scheduled' and p.woovi_amount_cents >= $1
        and not exists (select 1 from public.woovi_withdrawals w where w.payout_id = p.id)
        and not exists (select 1 from public.woovi_withdrawal_allocations a
                         join public.woovi_delivery_credits c on c.delivery_id = a.delivery_id
                        where a.payout_id = p.id and c.status <> 'creditado')
      limit 200`, [minCents]);
  let created = 0;
  for (const payout of payouts) {
    const row = await one(db,
      `insert into public.woovi_withdrawals
         (kind, payout_id, courier_id, amount_cents, correlation_id, status)
       values ('weekly', $1, $2, $3, $4, 'pendente')
       on conflict (payout_id) do nothing returning id`,
      [payout.id, payout.courier_id, Number(payout.woovi_amount_cents),
       `go-woovi-saque-${payout.id}`]);
    if (row) created += 1;
  }
  return created;
}

/** Saldo que o motoboy pode sacar agora: creditado e ainda não vinculado. */
export async function courierWithdrawableCents(db: Db, courierId: string): Promise<number> {
  const row = await one<{ total: number }>(db,
    `select coalesce(sum(amount_cents), 0)::bigint as total
       from public.woovi_delivery_credits
      where courier_id = $1 and status = 'creditado'
        and payout_id is null and withdrawal_id is null`,
    [courierId]);
  return Number(row?.total ?? 0);
}

/**
 * Consome créditos creditados (FIFO) até o valor do saque, registrando
 * a alocação. Saque parcial consome parte do último crédito; o
 * restante continua disponível. Pressupõe transação.
 */
export async function allocateWooviCredits(
  db: Db, courierId: string, amountCents: number,
  link: { withdrawalId?: string; payoutId?: string },
): Promise<number> {
  const rows = await query<{ delivery_id: string; amount_cents: number }>(db,
    `select delivery_id, amount_cents from public.woovi_delivery_credits
      where courier_id = $1 and status = 'creditado' and amount_cents > 0
        and payout_id is null and withdrawal_id is null
      order by created_at for update`,
    [courierId]);
  let remaining = amountCents;
  for (const row of rows) {
    if (remaining <= 0) break;
    const take = Math.min(Number(row.amount_cents), remaining);
    if (take <= 0) continue;
    remaining -= take;
    await query(db,
      `insert into public.woovi_withdrawal_allocations
         (withdrawal_id, payout_id, delivery_id, amount_cents)
       values ($1, $2, $3, $4)`,
      [link.withdrawalId ?? null, link.payoutId ?? null, row.delivery_id, take]);
    const left = Number(row.amount_cents) - take;
    await query(db,
      // $2::bigint em todo uso: sem o cast o PG deduz bigint da
      // atribuição e integer da comparação com 0 e recusa a query
      // inteira (42P08) — era o erro ao registrar o saque.
      `update public.woovi_delivery_credits
          set amount_cents = $2::bigint,
              withdrawal_id = case when $2::bigint = 0 then $3::uuid else withdrawal_id end,
              payout_id = case when $2::bigint = 0 then $4::uuid else payout_id end,
              updated_at = now()
        where delivery_id = $1`,
      [row.delivery_id, left, link.withdrawalId ?? null, link.payoutId ?? null]);
  }
  return amountCents - remaining;
}

/**
 * Devolve os créditos alocados a um saque do motoboy recusado pelo
 * gateway: o dinheiro continua na subconta, então o saldo volta a
 * ser sacável (nada de saldo zerado com o valor preso num saque em
 * erro). Pressupõe transação. O retry do Admin re-aloca antes de
 * chamar o gateway (ensureWithdrawalAllocation).
 */
export async function releaseWithdrawalAllocations(
  db: Db, withdrawalId: string,
): Promise<number> {
  const allocations = await query<{ delivery_id: string; amount_cents: number }>(db,
    `select delivery_id, amount_cents from public.woovi_withdrawal_allocations
      where withdrawal_id = $1 for update`,
    [withdrawalId]).catch(() => []);
  let released = 0;
  for (const alloc of allocations) {
    released += Number(alloc.amount_cents);
    await query(db,
      `update public.woovi_delivery_credits
          set amount_cents = amount_cents + $2, status = 'creditado',
              withdrawal_id = case when withdrawal_id = $3::uuid then null
                                   else withdrawal_id end,
              updated_at = now()
        where delivery_id = $1`,
      [alloc.delivery_id, Number(alloc.amount_cents), withdrawalId]);
  }
  if (allocations.length) {
    await query(db,
      'delete from public.woovi_withdrawal_allocations where withdrawal_id = $1',
      [withdrawalId]);
  }
  return released;
}

/**
 * Retry de saque em erro: garante a alocação antes de chamar o
 * gateway, na mesma transação do claim. A recusa liberou os créditos
 * (motoboy pode ter sacado por um saque novo); se o saldo livre não
 * cobre o valor, devolve false e o retry NÃO chama o gateway —
 * nunca paga duas vezes o mesmo valor. Alocação antiga ainda presa
 * (erro anterior a esta correção) é reaproveitada.
 */
async function ensureWithdrawalAllocation(
  db: Db, withdrawal: WithdrawalRow,
): Promise<boolean> {
  const amount = Number(withdrawal.amount_cents);
  const existing = await one<{ total: number }>(db,
    `select coalesce(sum(amount_cents), 0)::bigint as total
       from public.woovi_withdrawal_allocations where withdrawal_id = $1`,
    [withdrawal.id]).catch(() => null);
  if (Number(existing?.total ?? 0) >= amount) return true;
  if (Number(existing?.total ?? 0) > 0) {
    await releaseWithdrawalAllocations(db, withdrawal.id);
  }
  const allocated = await allocateWooviCredits(
    db, withdrawal.courier_id, amount, { withdrawalId: withdrawal.id });
  if (allocated < amount) {
    await releaseWithdrawalAllocations(db, withdrawal.id);
    return false;
  }
  return true;
}

export interface CourierWithdrawResult {
  withdrawal_id: string;
  amount_cents: number;
  status: string;
  already_active: boolean;
}

/**
 * Botão Sacar do motoboy (modo anytime/both): saca todo o saldo
 * creditado e livre para a chave Pix CPF dele. Duplo toque devolve o
 * saque já ativo; saldo pendente/não creditado não entra; mínimo do
 * Admin respeitado. O processamento roda em seguida (processWoovi-
 * Withdrawals), com a mesma trava de retry/extrato do semanal.
 */
export async function requestCourierWithdraw(
  courierId: string,
  opts: { idempotencyKey?: string | null; amountCents?: number | null } = {},
  runTx: RunTx = defaultRunTx,
): Promise<CourierWithdrawResult> {
  if (!wooviEnabled()) {
    throw new ApiError(409, 'payments_disabled', 'Saque pela Woovi está desligado no momento.');
  }
  try {
    return await requestCourierWithdrawTx(courierId, opts, runTx);
  } catch (e) {
    // Deadlock/serialização com o worker: uma repetição resolve e
    // nunca duplica (a transação que perdeu foi revertida inteira).
    const code = (e as { code?: string })?.code;
    if (code === '40P01' || code === '40001') {
      return requestCourierWithdrawTx(courierId, opts, runTx);
    }
    throw e;
  }
}

async function requestCourierWithdrawTx(
  courierId: string,
  opts: { idempotencyKey?: string | null; amountCents?: number | null },
  runTx: RunTx,
): Promise<CourierWithdrawResult> {
  return runTx(async (db) => {
    // Trava por motoboy: saque x fechamento semanal nunca consomem
    // os mesmos créditos ao mesmo tempo (pagamento dobrado).
    await query(db, "select pg_advisory_xact_lock(hashtext('go-courier-money:' || $1))", [courierId]);
    const cfg = await getMonetizationConfig(db);
    if (cfg.woovi_withdraw_mode === 'weekly') {
      throw new ApiError(409, 'withdraw_weekly_only',
        'O saque é automático no fechamento semanal. O botão de sacar a qualquer hora está desligado.');
    }
    const active = await one<{ id: string; amount_cents: number; status: string }>(db,
      `select id, amount_cents, status from public.woovi_withdrawals
        where courier_id = $1 and kind = 'courier'
          and status in ('pendente', 'processando')
        order by created_at limit 1`,
      [courierId]);
    if (active) {
      return {
        withdrawal_id: active.id, amount_cents: Number(active.amount_cents),
        status: active.status, already_active: true,
      };
    }
    const sub = await one<{ status: string }>(db,
      'select status from public.courier_woovi_subaccounts where courier_id = $1', [courierId]);
    if (sub?.status !== 'ativa') {
      throw new ApiError(409, 'subaccount_not_active',
        'Sua subconta ainda não está ativa. O saque libera quando ela ativar.');
    }
    const available = await courierWithdrawableCents(db, courierId);
    if (available <= 0) {
      throw new ApiError(422, 'nothing_to_withdraw',
        'Nenhum saldo confirmado na subconta para sacar agora.');
    }
    // Valor parcial digitado ou tudo. Trava no servidor: nunca acima
    // do saldo disponível, nunca abaixo do mínimo por saque (padrão
    // R$ 150 do dono; restante abaixo do mínimo espera acumular).
    const amount = opts.amountCents == null
      ? available : Math.round(opts.amountCents);
    if (!(amount > 0) || amount > available) {
      throw new ApiError(422, 'above_balance',
        'Valor maior que o saldo disponível para saque.');
    }
    if (amount < cfg.woovi_withdraw_min_cents) {
      const falta = cfg.woovi_withdraw_min_cents - available;
      throw new ApiError(422, 'below_minimum',
        `Saque mínimo de R$ ${(cfg.woovi_withdraw_min_cents / 100).toFixed(2).replace('.', ',')} por saque.`
        + (falta > 0
          ? ` Faltam R$ ${(falta / 100).toFixed(2).replace('.', ',')} de saldo para liberar.`
          : ''));
    }
    const prior = await withdrawsThisWeek(db, courierId, cfg);
    const decision = wooviWithdrawFee(cfg, amount, prior);
    if (decision.send_cents <= 0) {
      throw new ApiError(422, 'below_fee',
        'Valor menor ou igual à taxa de saque. Continue entregando e saque depois.');
    }
    const idem = opts.idempotencyKey
      ? `woovi-saque:${courierId}:${opts.idempotencyKey}` : null;
    const row = await one<{ id: string }>(db,
      `insert into public.woovi_withdrawals
         (kind, courier_id, amount_cents, correlation_id, idempotency_key, status)
       values ('courier', $1, $2, $3, $4, 'pendente')
       on conflict (idempotency_key) do nothing returning id`,
      [courierId, amount, `go-woovi-saque-motoboy-${crypto.randomUUID()}`, idem]);
    if (!row) {
      const existing = await one<{ id: string; amount_cents: number; status: string }>(db,
        'select id, amount_cents, status from public.woovi_withdrawals where idempotency_key = $1',
        [idem]);
      return {
        withdrawal_id: existing!.id, amount_cents: Number(existing!.amount_cents),
        status: existing!.status, already_active: true,
      };
    }
    const allocated = await allocateWooviCredits(db, courierId, amount, { withdrawalId: row.id });
    if (allocated < amount) {
      throw new ApiError(409, 'balance_changed',
        'O saldo mudou durante o saque. Confira o valor e tente de novo.');
    }
    return {
      withdrawal_id: row.id, amount_cents: amount,
      status: 'pendente', already_active: false,
    };
  });
}

/**
 * Baixa contábil do saque pago: debita a carteira do motoboy uma vez,
 * marca os créditos como pagos e fecha o ciclo quando a parte manual
 * também já foi confirmada (ou não existe). Pressupõe transação.
 */
async function finalizeWithdrawalPaid(
  db: Db, withdrawal: WithdrawalRow, feeCents: number | null, providerStatus: string | null,
): Promise<void> {
  const amount = Number(withdrawal.amount_cents);
  const claimed = await query(db,
    `update public.woovi_withdrawals
        set status = 'pago', fee_cents = coalesce($2, fee_cents),
            provider_status = coalesce($3, provider_status),
            paid_at = coalesce(paid_at, now()), last_error = null, updated_at = now()
      where id = $1 and status in ('pendente', 'processando', 'erro')
      returning id`,
    [withdrawal.id, feeCents, providerStatus]);
  // Fallback manual já assumiu (ou já estava pago): não baixa de novo.
  if (!claimed.length) return;
  // Crédito totalmente consumido vira 'pago'; restante parcial
  // continua 'creditado' e disponível para o próximo saque.
  await query(db,
    `update public.woovi_delivery_credits
        set status = 'pago', paid_at = coalesce(paid_at, now()), updated_at = now()
      where amount_cents = 0
        and (withdrawal_id = $1 or ($2::uuid is not null and payout_id = $2))`,
    [withdrawal.id, withdrawal.payout_id]);
  const wallet = await one<{ available_cents: number }>(db,
    'select available_cents from public.wallets where courier_id = $1 for update',
    [withdrawal.courier_id]);
  const walletCents = Number(wallet?.available_cents ?? 0);
  if (walletCents >= amount) {
    await query(db,
      'update public.wallets set available_cents = available_cents - $2, updated_at = now() where courier_id = $1',
      [withdrawal.courier_id, amount]);
  }
  await query(db,
    `insert into public.financial_transactions(
       courier_id, payout_id, kind, amount_cents, bucket, available_at, released_at,
       idempotency_key, description)
     values ($1, $2, 'payout', $3, 'available', now(), now(), $4, $5)
     on conflict (idempotency_key) do nothing`,
    [withdrawal.courier_id, withdrawal.payout_id, amount,
     withdrawal.payout_id ? `payout_tx:${withdrawal.payout_id}:woovi` : `payout_tx:woovi:${withdrawal.id}`,
     withdrawal.kind === 'weekly'
       ? 'Repasse semanal via Woovi (subconta)' : 'Saque da subconta Woovi']);
  if (withdrawal.payout_id) {
    await query(db,
      `update public.payouts
          set status = 'done', confirmed_at = now(), updated_at = now()
        where id = $1 and status = 'scheduled'
          and (woovi_amount_cents >= amount_cents or manual_confirmed_at is not null)`,
      [withdrawal.payout_id]);
  }
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [withdrawal.courier_id, 'payout_done', 'Saque realizado',
     `Seu saque de R$ ${(amount / 100).toFixed(2).replace('.', ',')} foi enviado via Pix.`,
     JSON.stringify({ withdrawal_id: withdrawal.id }),
     `woovi-saque-pago:${withdrawal.id}`]);
}

/**
 * Quando o motoboy paga a taxa: o saque saiu bruto-taxa e a taxa ficou
 * reservada na subconta; debita de volta para a conta principal, que
 * foi de onde a Woovi cobrou a taxa. Best-effort com registro: se
 * falhar, o saque continua pago e o Admin vê o erro para conferir.
 */
async function debitFeeBack(
  withdrawal: WithdrawalRow, decision: WooviFeeDecision,
): Promise<void> {
  if (decision.payer !== 'courier' || decision.fee_cents <= 0 || !withdrawal.pix_key) return;
  try {
    await wooviRequest(
      'POST', `/api/v1/subaccount/${encodeURIComponent(withdrawal.pix_key)}/debit`,
      { value: decision.fee_cents, description: `GOLEVA taxa saque ${withdrawal.correlation_id}` });
  } catch {
    // Conferência manual no Admin; nunca desfaz o saque já pago.
  }
}

/**
 * Processa saques pendentes (semanal e do motoboy). Antes de repetir
 * chamada incerta confere o extrato pelo correlationID; erro
 * definitivo (chave inválida/bloqueada) fica 'erro' visível no Admin
 * com fallback manual — nunca repete às cegas nem paga duas vezes.
 */
export async function processWooviWithdrawals(
  opts: { limit?: number; withdrawalId?: string; force?: boolean } = {},
  runTx: RunTx = defaultRunTx,
): Promise<ProcessWooviMoneyResult> {
  const result = emptyMoney();
  if (!result.enabled) return result;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  await runTx(async (db) => {
    await query(db,
      `update public.woovi_withdrawals
          set status = 'pendente', next_attempt_at = now(), updated_at = now()
        where status = 'processando'
          and last_attempt_at < now() - ($1 || ' minutes')::interval`,
      [String(STALE_PROCESSING_MINUTES)]);
    await ensureWeeklyWithdrawals(db);
  });
  const candidates = await runTx((db) => query<WithdrawalRow>(db,
    `${WITHDRAWAL_SQL}
      where (w.status = 'pendente'
             or ($1::boolean and w.status = 'erro'))
        and ($1::boolean or w.next_attempt_at is null or w.next_attempt_at <= now())
        and ($2::uuid is null or w.id = $2)
      order by w.created_at limit $3`,
    [!!opts.force, opts.withdrawalId ?? null, limit]));

  for (const withdrawal of candidates) {
    const claimed = await runTx(async (db) => {
      const claim = await one<{ attempts: number }>(db,
        `update public.woovi_withdrawals
            set status = 'processando', attempts = attempts + 1,
                last_attempt_at = now(), updated_at = now()
          where id = $1 and status in ('pendente', 'erro')
          returning attempts`,
        [withdrawal.id]);
      if (!claim) return null;
      // Retry do Admin de saque do motoboy em erro: a recusa liberou
      // os créditos; re-aloca atomicamente aqui. Sem saldo livre
      // (já sacou por outro saque) não chama o gateway de novo.
      if (withdrawal.status === 'erro' && withdrawal.kind === 'courier'
        && !await ensureWithdrawalAllocation(db, withdrawal)) {
        await query(db,
          `update public.woovi_withdrawals
              set status = 'erro', next_attempt_at = null, updated_at = now(),
                  last_error = 'Saldo já sacado ou insuficiente para repetir este saque; confira no painel.'
            where id = $1`,
          [withdrawal.id]);
        return { attempts: claim.attempts, blocked: true };
      }
      return { attempts: claim.attempts, blocked: false };
    });
    if (!claimed) continue;
    result.attempted += 1;
    if (claimed.blocked) { result.errors += 1; continue; }
    const finish = (status: string, error: string | null, nextAttemptAt: Date | null) =>
      runTx(async (db) => {
        await query(db,
          `update public.woovi_withdrawals
              set status = $2, last_error = $3, next_attempt_at = $4, updated_at = now()
            where id = $1 and status = 'processando'`,
          [withdrawal.id, status, error, nextAttemptAt?.toISOString() ?? null]);
        // Recusa definitiva do saque do motoboy: o dinheiro ficou na
        // subconta, então os créditos voltam ao saldo sacável na
        // mesma transação. Semanal mantém a alocação do ciclo (um
        // valor, um caminho: retry ou fallback manual do Admin).
        if (status === 'erro' && withdrawal.kind === 'courier') {
          await releaseWithdrawalAllocations(db, withdrawal.id);
        }
      });
    const retryAt = () => new Date(Date.now() + wooviBackoffMs(claimed.attempts));

    if (withdrawal.sub_status !== 'ativa' || !withdrawal.pix_key) {
      await finish('erro', 'subconta_nao_ativa', null);
      result.errors += 1;
      continue;
    }
    try {
      if (claimed.attempts > 1
        && await statementHasCorrelation(withdrawal.pix_key, withdrawal.correlation_id)) {
        const cfg0 = await runTx((db) => getMonetizationConfig(db));
        const prior0 = await runTx((db) => withdrawsThisWeek(db, withdrawal.courier_id, cfg0));
        const decision0 = wooviWithdrawFee(
          cfg0, Number(withdrawal.amount_cents), Math.max(0, prior0 - 1));
        await debitFeeBack(withdrawal, decision0);
        await runTx((db) => finalizeWithdrawalPaid(db, withdrawal, decision0.fee_cents, 'statement'));
        result.done += 1;
        continue;
      }
      const cfg = await runTx((db) => getMonetizationConfig(db));
      const prior = await runTx((db) => withdrawsThisWeek(db, withdrawal.courier_id, cfg));
      // O saque atual já conta na semana; grátis é o primeiro.
      const decision = wooviWithdrawFee(cfg, Number(withdrawal.amount_cents), Math.max(0, prior - 1));
      if (decision.send_cents <= 0) {
        await finish('erro', 'valor_menor_que_taxa', null);
        result.errors += 1;
        continue;
      }
      const { status, data } = await wooviRequest(
        'POST', `/api/v1/subaccount/${encodeURIComponent(withdrawal.pix_key)}/withdraw`,
        { value: decision.send_cents, correlationID: withdrawal.correlation_id });
      if (status >= 200 && status < 300) {
        const transaction = (data.transaction ?? {}) as Record<string, unknown>;
        const feeRaw = transaction.fee ?? transaction.feeValue ?? data.fee;
        const fee = Number.isFinite(Number(feeRaw)) && feeRaw != null
          ? Number(feeRaw) : decision.fee_cents;
        await debitFeeBack(withdrawal, { ...decision, fee_cents: fee });
        await runTx((db) => finalizeWithdrawalPaid(
          db, withdrawal, fee,
          typeof transaction.status === 'string' ? transaction.status : 'CREATED'));
        result.done += 1;
        continue;
      }
      const error = providerErrorText(data, status);
      if (status >= 500 || status === 429) {
        await finish('pendente', error, retryAt());
        result.pending += 1;
      } else {
        await finish('erro', error, null);
        result.errors += 1;
      }
    } catch (e) {
      const error = sanitizeWooviError(e instanceof Error ? e.message : 'woovi_indisponivel');
      await finish('pendente', error, retryAt());
      result.pending += 1;
    }
  }
  return result;
}

/**
 * Webhook OPENPIX:MOVEMENT_FAILED: saque aceito que falhou depois.
 * Reverte a baixa (carteira + ledger) e marca erro para o Admin —
 * sem isso o motoboy ficaria sem o dinheiro e sem o saldo.
 */
export async function handleWooviMovementFailed(
  db: Db, correlationId: string, errorText: string,
): Promise<boolean> {
  const withdrawal = await one<WithdrawalRow & { fee_cents: number | null }>(db,
    `${WITHDRAWAL_SQL} where w.correlation_id = $1 for update of w`, [correlationId]);
  if (!withdrawal || withdrawal.status === 'erro' || withdrawal.status === 'manual') return false;
  const wasPaid = withdrawal.status === 'pago';
  await query(db,
    `update public.woovi_withdrawals
        set status = 'erro', last_error = $2, updated_at = now() where id = $1`,
    [withdrawal.id, sanitizeWooviError(errorText)]);
  // Falhou antes de pagar: créditos do saque do motoboy voltam ao
  // saldo sacável (o caminho pago libera abaixo, com a baixa).
  if (!wasPaid && withdrawal.kind === 'courier') {
    await releaseWithdrawalAllocations(db, withdrawal.id);
  }
  if (wasPaid) {
    const amount = Number(withdrawal.amount_cents);
    await query(db,
      `insert into public.wallets(courier_id, available_cents) values ($1, $2)
       on conflict (courier_id) do update
         set available_cents = public.wallets.available_cents + $2, updated_at = now()`,
      [withdrawal.courier_id, amount]);
    await query(db,
      `insert into public.financial_transactions(
         courier_id, payout_id, kind, amount_cents, bucket, available_at, released_at,
         idempotency_key, description)
       values ($1, $2, 'payout_reversal', $3, 'available', now(), now(), $4,
               'Saque Woovi falhou: saldo devolvido')
       on conflict (idempotency_key) do nothing`,
      [withdrawal.courier_id, withdrawal.payout_id, amount,
       `payout_reversal:woovi:${withdrawal.id}`]);
    const allocations = await query<{ delivery_id: string; amount_cents: number }>(db,
      `select delivery_id, amount_cents from public.woovi_withdrawal_allocations
        where withdrawal_id = $1 or ($2::uuid is not null and payout_id = $2)`,
      [withdrawal.id, withdrawal.payout_id]).catch(() => []);
    for (const alloc of allocations) {
      await query(db,
        `update public.woovi_delivery_credits
            set amount_cents = amount_cents + $2, status = 'creditado',
                paid_at = null, withdrawal_id = null, payout_id = null,
                updated_at = now()
          where delivery_id = $1`,
        [alloc.delivery_id, Number(alloc.amount_cents)]);
    }
    await query(db,
      `delete from public.woovi_withdrawal_allocations
        where withdrawal_id = $1 or ($2::uuid is not null and payout_id = $2)`,
      [withdrawal.id, withdrawal.payout_id]).catch(() => undefined);
    if (!allocations.length) {
      await query(db,
        `update public.woovi_delivery_credits
            set status = 'creditado', paid_at = null, updated_at = now()
          where withdrawal_id = $1 or ($2::uuid is not null and payout_id = $2)`,
        [withdrawal.id, withdrawal.payout_id]);
    }
    if (withdrawal.payout_id) {
      await query(db,
        `update public.payouts set status = 'scheduled', confirmed_at = null, updated_at = now()
          where id = $1 and status = 'done'`,
        [withdrawal.payout_id]);
    }
  }
  return true;
}

/**
 * Fallback manual do Admin: a parte Woovi do ciclo volta para a fila
 * manual (Pix do Admin) e os créditos viram débito pendente para o
 * dinheiro voltar da subconta à conta principal. Um valor, um caminho.
 */
export async function fallbackWooviPayoutToManual(
  db: Db, payoutId: string, actorId: string,
): Promise<{ woovi_amount_cents: number }> {
  const payout = await one<{
    id: string; courier_id: string; amount_cents: number;
    woovi_amount_cents: number; status: string; manual_confirmed_at: string | null;
  }>(db, 'select * from public.payouts where id = $1 for update', [payoutId]);
  if (!payout) throw new ApiError(404, 'not_found', 'Repasse não encontrado.');
  const wooviAmount = Number(payout.woovi_amount_cents);
  if (payout.status === 'done' || wooviAmount <= 0) {
    throw new ApiError(409, 'nothing_to_fallback',
      'Este repasse não tem parte Woovi aguardando para passar ao manual.');
  }
  const paid = await one(db,
    `select id from public.woovi_withdrawals
      where payout_id = $1 and status = 'pago'`, [payoutId]);
  if (paid) {
    throw new ApiError(409, 'already_paid', 'O saque Woovi deste ciclo já foi pago.');
  }
  const processing = await one(db,
    `select id from public.woovi_withdrawals
      where payout_id = $1 and status = 'processando' for update`, [payoutId]);
  if (processing) {
    throw new ApiError(409, 'withdraw_processing',
      'O saque Woovi está em processamento agora. Aguarde o resultado antes de passar para o manual.');
  }
  await query(db,
    `update public.woovi_withdrawals set status = 'manual', updated_at = now()
      where payout_id = $1 and status in ('pendente', 'erro')`,
    [payoutId]);
  const allocations = await query<{ delivery_id: string; amount_cents: number }>(db,
    `select delivery_id, amount_cents from public.woovi_withdrawal_allocations
      where payout_id = $1`, [payoutId]).catch(() => []);
  for (const alloc of allocations) {
    await query(db,
      `update public.woovi_delivery_credits
          set amount_cents = amount_cents + $2, updated_at = now()
        where delivery_id = $1`,
      [alloc.delivery_id, Number(alloc.amount_cents)]);
  }
  await query(db,
    'delete from public.woovi_withdrawal_allocations where payout_id = $1',
    [payoutId]).catch(() => undefined);
  await query(db,
    `update public.woovi_delivery_credits
        set status = case when status = 'creditado' then 'debito_pendente' else 'manual' end,
            payout_id = null, withdrawal_id = null,
            next_attempt_at = now(), updated_at = now()
      where (payout_id = $1 or delivery_id = any($2::uuid[]))
        and status in ('pendente', 'erro', 'creditado')`,
    [payoutId, allocations.map((a) => a.delivery_id)]);
  // Se a parte manual já foi confirmada, o que resta a pagar é só a
  // parte Woovi: amount vira o restante e manual_confirmed_at limpa,
  // senão confirmar de novo debitaria a parte manual duas vezes (ou
  // travaria no already_confirmed e o restante nunca sairia).
  if (payout.manual_confirmed_at) {
    await query(db,
      `update public.payouts
          set woovi_amount_cents = 0, method = 'manual_pix',
              amount_cents = $2, manual_confirmed_at = null, updated_at = now()
        where id = $1`,
      [payoutId, wooviAmount]);
  } else {
    await query(db,
      `update public.payouts
          set woovi_amount_cents = 0, method = 'manual_pix', updated_at = now()
        where id = $1`,
      [payoutId]);
  }
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, 'woovi.payout_manual_fallback', 'payouts', $2, $3::jsonb)`,
    [actorId, payoutId, JSON.stringify({
      courier_id: payout.courier_id, woovi_amount_cents: wooviAmount,
    })]);
  return { woovi_amount_cents: wooviAmount };
}

/** Retry completo do Admin/worker: subcontas, créditos, débitos, saques. */
export async function processWooviAll(
  opts: { force?: boolean } = {},
  runTx: RunTx = defaultRunTx,
) {
  // Worker (sem force): só pendentes automáticos; erro/revisão só
  // no retry manual do Admin (force).
  const subaccounts = await backfillWooviSubaccounts(runTx,
    { includeReview: !!opts.force });
  const credits = await processWooviCredits({ force: opts.force }, runTx);
  const debits = await processWooviDebits({ force: opts.force }, runTx);
  const withdrawals = await processWooviWithdrawals({ force: opts.force }, runTx);
  return { subaccounts, credits, debits, withdrawals };
}
