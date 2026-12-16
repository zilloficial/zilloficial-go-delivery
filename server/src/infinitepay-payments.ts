import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';
import { paymentCheck, validatePaymentCheck, type PaymentCheck } from './infinitepay';
import { confirmRecharge } from './recharge';
import { confirmSubscriptionPayment } from './subscription';

/**
 * Confirmação de pagamento InfinitePay — um único caminho para webhook e
 * retorno do navegador (confirm-return). O redirect/webhook é só gatilho:
 * quem prova o pagamento é o payment_check (paid=true, amount conferindo,
 * paid_amount >= esperado). Crédito/ativação uma única vez, em transação,
 * com auditoria. Toggle desligado NÃO impede confirmar link já gerado
 * (dinheiro que entrou credita), inclusive link expirado/falho.
 */

export type InfinitePayKind = 'recharge' | 'subscription';

export interface ConfirmInfinitePayInput {
  order_nsu: string;
  transaction_nsu: string;
  slug: string;
  /** Dicas do webhook (o payment_check manda no capture_method). */
  capture_method?: string | null;
  receipt_url?: string | null;
  source: 'webhook' | 'return';
  /** No retorno, a cobrança precisa ser do usuário autenticado. */
  ownerId?: string;
}

export interface ConfirmInfinitePayResult {
  /** Status atual da cobrança (pending/confirmed/...) ou 'unknown'. */
  status: string;
  kind: InfinitePayKind | null;
  duplicate?: boolean;
  /** Motivo de não creditar, quando aplicável (auditoria; não vaza p/ fora). */
  reason?: string;
}

interface ChargeRow {
  id: string;
  owner_id: string;
  status: string;
  provider: string;
  expected_cents: number;
  provider_transaction_nsu: string | null;
  [k: string]: unknown;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findCharge(
  db: Db, orderNsu: string,
): Promise<{ kind: InfinitePayKind; row: ChargeRow } | null> {
  if (!UUID_RE.test(orderNsu)) return null;
  const rec = await one<ChargeRow>(db,
    `select id, merchant_id as owner_id, status, provider,
            total_cents as expected_cents, provider_transaction_nsu
       from public.merchant_recharges where id = $1`, [orderNsu]);
  if (rec) return { kind: 'recharge', row: rec };
  const pay = await one<ChargeRow>(db,
    `select id, courier_id as owner_id, status, provider,
            amount_cents as expected_cents, provider_transaction_nsu
       from public.subscription_payments where id = $1`, [orderNsu]);
  if (pay) return { kind: 'subscription', row: pay };
  return null;
}

async function audit(
  db: Db, action: string, entity: string, entityId: string,
  data: Record<string, unknown>, actorId: string | null = null,
): Promise<void> {
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [actorId, action, entity, entityId.slice(0, 120), JSON.stringify(data)]);
}

export interface ConfirmDeps {
  /** Transação (injetável p/ testes sem Postgres). */
  runTx?: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
  /** payment_check (injetável p/ testes; padrão: cliente real c/ fetch). */
  check?: (input: { order_nsu: string; transaction_nsu: string; slug: string }) => Promise<PaymentCheck>;
}

export async function confirmInfinitePayPayment(
  input: ConfirmInfinitePayInput,
  deps: ConfirmDeps = {},
): Promise<ConfirmInfinitePayResult> {
  const runTx = deps.runTx ?? ((fn) => tx(null, fn));
  const check = deps.check ?? paymentCheck;
  const { order_nsu, transaction_nsu, slug } = input;

  const found = await runTx((db) => findCharge(db, order_nsu));
  if (!found) {
    // order_nsu desconhecido: registra e ignora (webhook responde 200 sem
    // vazar; retorno autenticado responde 404 na rota).
    await runTx((db) => audit(db, 'infinitepay.unknown_order', 'infinitepay_webhook',
      order_nsu, { transaction_nsu, slug, source: input.source }, input.ownerId ?? null))
      .catch(() => undefined);
    return { status: 'unknown', kind: null, reason: 'unknown_order' };
  }
  const { kind, row } = found;
  const entity = kind === 'recharge' ? 'merchant_recharges' : 'subscription_payments';

  if (input.ownerId && row.owner_id !== input.ownerId) {
    return { status: 'unknown', kind: null, reason: 'not_owner' };
  }
  if (row.provider !== 'infinitepay') {
    await runTx((db) => audit(db, 'infinitepay.provider_mismatch', entity, row.id,
      { provider: row.provider, transaction_nsu, source: input.source }, input.ownerId ?? null))
      .catch(() => undefined);
    return { status: row.status, kind, reason: 'provider_mismatch' };
  }
  if (row.status === 'confirmed') {
    // Repetido (webhook/retorno): não credita de novo. Completa dados do
    // provedor que faltarem, sem chamar o payment_check outra vez.
    const sameTxn = !row.provider_transaction_nsu
      || row.provider_transaction_nsu === transaction_nsu;
    await runTx(async (db) => {
      if (sameTxn) {
        const info = {
          captureMethod: input.capture_method ?? null,
          receiptUrl: input.receipt_url ?? null,
          transactionNsu: transaction_nsu,
          invoiceSlug: slug,
        };
        if (kind === 'recharge') await confirmRecharge(db, row.id, info);
        else await confirmSubscriptionPayment(db, row.id, info);
      }
      await audit(db, 'infinitepay.duplicate', entity, row.id,
        { kind, transaction_nsu, slug, source: input.source, same_transaction: sameTxn },
        input.ownerId ?? null);
    });
    return { status: 'confirmed', kind, duplicate: true };
  }
  if (row.status === 'refunded' || row.status === 'chargeback') {
    await runTx((db) => audit(db, 'infinitepay.ignored_terminal', entity, row.id,
      { kind, status: row.status, transaction_nsu, source: input.source }, input.ownerId ?? null))
      .catch(() => undefined);
    return { status: row.status, kind, reason: 'terminal_status' };
  }

  // Prova do pagamento: payment_check obrigatório (webhook sem assinatura,
  // redirect é só UX). Erro transitório do provedor propaga (502 = retry).
  const result = await check({ order_nsu, transaction_nsu, slug });
  const expected = Number(row.expected_cents);
  const verdict = validatePaymentCheck(result, expected);
  if (!verdict.ok) {
    await runTx((db) => audit(db, 'infinitepay.not_confirmed', entity, row.id, {
      kind, reason: verdict.reason, expected_cents: expected,
      amount: result.amount, paid_amount: result.paid_amount, paid: result.paid,
      capture_method: result.capture_method, transaction_nsu, slug, source: input.source,
    }, input.ownerId ?? null)).catch(() => undefined);
    return { status: row.status, kind, reason: verdict.reason };
  }

  const previousStatus = row.status;
  const captureMethod = result.capture_method ?? input.capture_method ?? null;
  const paidAmount = result.paid_amount ?? result.amount;
  try {
    const out = await runTx(async (db) => {
      // Serializa confirmações da mesma transação do provedor entre tipos
      // (recarga x assinatura): sem isto, as duas podiam não ver o clash.
      await query(db, 'select pg_advisory_xact_lock(hashtext($1))', [`infinitepay-txn:${transaction_nsu}`]);
      // A mesma transação do provedor não credita duas cobranças (nem de
      // tipos diferentes): se já está gravada em outra, não credita.
      const clash = await one<{ id: string }>(db,
        `select id from (
           select id from public.merchant_recharges
            where provider_transaction_nsu = $1 and id <> $2
           union all
           select id from public.subscription_payments
            where provider_transaction_nsu = $1 and id <> $2
         ) t limit 1`, [transaction_nsu, order_nsu]);
      if (clash) {
        await audit(db, 'infinitepay.transaction_reused', entity, row.id,
          { kind, transaction_nsu, other_id: clash.id, source: input.source },
          input.ownerId ?? null);
        return { status: row.status, kind, reason: 'transaction_reused' } as ConfirmInfinitePayResult;
      }
      const info = {
        captureMethod,
        paidAmountCents: paidAmount,
        transactionNsu: transaction_nsu,
        invoiceSlug: slug,
        receiptUrl: input.receipt_url ?? null,
      };
      const confirmed = kind === 'recharge'
        ? await confirmRecharge(db, row.id, info)
        : await confirmSubscriptionPayment(db, row.id, info);
      await audit(db, 'infinitepay.payment_confirmed', entity, row.id, {
        kind, order_nsu, transaction_nsu, invoice_slug: slug,
        capture_method: captureMethod, amount_cents: result.amount,
        paid_amount_cents: paidAmount, installments: result.installments,
        previous_status: previousStatus,
        // Link expirado/falho/cancelado que pagou: dinheiro entrou,
        // credita/ativa e registra (cancelar nunca apaga pagamento).
        paid_after_expiry: ['expired', 'failed', 'cancelled'].includes(previousStatus),
        paid_after_cancel: previousStatus === 'cancelled',
        duplicate: confirmed.duplicate, source: input.source,
      }, input.ownerId ?? null);
      return {
        status: 'confirmed', kind, duplicate: confirmed.duplicate,
      } as ConfirmInfinitePayResult;
    });
    return out;
  } catch (e) {
    // Corrida com outra confirmação da mesma transação: o índice único
    // barrou a segunda — registra e responde sem creditar de novo.
    if (e instanceof ApiError && e.code === 'duplicate_request') {
      await runTx((db) => audit(db, 'infinitepay.transaction_reused', entity, row.id,
        { kind, transaction_nsu, source: input.source }, input.ownerId ?? null))
        .catch(() => undefined);
      const fresh = await runTx((db) => findCharge(db, order_nsu)).catch(() => null);
      return { status: fresh?.row.status ?? row.status, kind, reason: 'transaction_reused' };
    }
    throw e;
  }
}
