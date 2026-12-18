import { one, query, type Db } from './db';
import { ApiError } from './errors';
import { getMonetizationConfig } from './monetization';

/**
 * Saque manual solicitado pelo motoboy (gateway InfinitePay).
 *
 * Decisão do dono (2026-12-16): os dois gateways funcionam conforme o
 * selecionado no Admin. Woovi = automático (crédito na subconta +
 * saque quando quiser). InfinitePay não tem split: o motoboy vê o
 * valor, solicita o saque no app, cai na fila do Admin e aprovar
 * significa "já mandei o Pix manual pra ele". A taxa de R$ 1,00 do
 * gateway permanece também no manual (decisão do dono 2026-12-16
 * 19:43): desconta em todo saque, qualquer gateway. A GOLEVA não cobra
 * % nem comissão sobre entrega; o R$ 1 é taxa do gateway pela
 * transação. amount_cents = bruto; Pix = bruto - fee_cents.
 *
 * Um valor, um caminho: o solicitável é a carteira menos o já
 * congelado em ciclos semanais, menos solicitações aguardando e
 * menos o saldo livre já creditado na subconta Woovi (esse sai pelo
 * botão Woovi mesmo após trocar o gateway). Aprovar/recusar vale
 * mesmo se o gateway selecionado mudar no meio — nada fica preso.
 *
 * Decisão do dono (2026-12-18): ao solicitar, a carteira zera na
 * hora — o bruto sai do saldo disponível e fica como saque
 * aguardando (prazo de até 3 horas pra equipe transferir, texto na
 * tela do motoboy). Recusar/cancelar devolve o valor à carteira;
 * aprovar não debita de novo. Solicitações antigas aguardando sem
 * wallet_debited_at debitam só na aprovação, como antes.
 */

const num = (v: unknown): number => Number(v ?? 0);
const iso = (v: unknown): string | null =>
  (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);

/** Solicitável manual a partir das parcelas (puro, testável). */
export function manualRequestableCents(parts: {
  walletCents: number; frozenCycleCents: number;
  pendingRequestsCents: number; wooviFreeCents: number;
}): number {
  return Math.max(0, parts.walletCents - parts.frozenCycleCents
    - parts.pendingRequestsCents - parts.wooviFreeCents);
}

async function requestableParts(db: Db, courierId: string) {
  const row = await one<Record<string, number>>(db, `
    select
      coalesce((select available_cents from public.wallets
                 where courier_id = $1), 0)::bigint as wallet_cents,
      coalesce((select sum(amount_cents) from public.payouts
                 where courier_id = $1
                   and status in ('scheduled', 'processing')), 0)::bigint
        as frozen_cents,
      -- Aguardando antiga (sem débito na carteira) ainda ocupa o
      -- saldo; a nova já saiu da carteira na solicitação, então não
      -- desconta duas vezes do solicitável.
      coalesce((select sum(amount_cents)
                  from public.manual_withdraw_requests
                 where courier_id = $1 and status = 'aguardando'
                   and wallet_debited_at is null), 0)::bigint
        as pending_cents,
      coalesce((select sum(amount_cents)
                  from public.manual_withdraw_requests
                 where courier_id = $1 and status = 'aguardando'), 0)::bigint
        as pending_total_cents,
      coalesce((select sum(amount_cents)
                  from public.woovi_delivery_credits
                 where courier_id = $1 and status = 'creditado'
                   and payout_id is null and withdrawal_id is null), 0)::bigint
        as woovi_free_cents`, [courierId]);
  return {
    walletCents: num(row?.wallet_cents),
    frozenCycleCents: num(row?.frozen_cents),
    pendingRequestsCents: num(row?.pending_cents),
    pendingTotalCents: num(row?.pending_total_cents),
    wooviFreeCents: num(row?.woovi_free_cents),
  };
}

/** Taxa do gateway no saque manual: mesma configuração do saque. */
export function manualWithdrawFeeCents(feeCents: number): number {
  return Math.max(0, Math.round(feeCents));
}

const requestView = (r: Record<string, unknown>) => ({
  id: String(r.id),
  amount_cents: num(r.amount_cents),
  fee_cents: num(r.fee_cents ?? 100),
  net_cents: Math.max(0, num(r.amount_cents) - num(r.fee_cents ?? 100)),
  status: String(r.status),
  requested_at: iso(r.requested_at),
  wallet_debited: r.wallet_debited_at != null,
  decided_at: iso(r.decided_at),
  decision_note: (r.decision_note as string | null) ?? null,
});

/** Visão do motoboy: gateway atual, solicitável, mínimo e solicitações. */
export async function courierManualWithdrawView(db: Db, courierId: string) {
  const cfg = await getMonetizationConfig(db);
  const parts = await requestableParts(db, courierId);
  const rows = await query<Record<string, unknown>>(db,
    `select * from public.manual_withdraw_requests
      where courier_id = $1 order by requested_at desc limit 10`, [courierId]);
  return {
    provider: cfg.recharge_provider,
    // Mesmo mínimo configurado do saque (R$ 150): regra única.
    min_cents: cfg.woovi_withdraw_min_cents,
    fee_cents: manualWithdrawFeeCents(cfg.woovi_withdraw_fee_cents),
    requestable_cents: manualRequestableCents(parts),
    pending_cents: parts.pendingTotalCents,
    requests: rows.map(requestView),
  };
}

/**
 * Motoboy solicita saque manual. Só com InfinitePay selecionada;
 * valor parcial ou tudo, mínimo do Admin, nunca acima do solicitável
 * (trava no servidor, carteira travada). Duplo toque com a mesma
 * chave devolve a solicitação existente.
 */
export async function requestManualWithdraw(
  db: Db, courierId: string,
  opts: { amountCents?: number | null; idempotencyKey?: string | null } = {},
) {
  const cfg = await getMonetizationConfig(db);
  if (cfg.recharge_provider !== 'infinitepay') {
    throw new ApiError(409, 'manual_withdraw_gateway',
      'O saque manual vale com a InfinitePay selecionada. '
      + 'Agora o saque é automático pela sua carteira.');
  }
  await one(db,
    'select available_cents from public.wallets where courier_id = $1 for update',
    [courierId]);
  const key = opts.idempotencyKey?.trim()
    ? `manual-withdraw:${courierId}:${opts.idempotencyKey.trim().slice(0, 80)}`
    : null;
  if (key) {
    const existing = await one<Record<string, unknown>>(db,
      'select * from public.manual_withdraw_requests where idempotency_key = $1',
      [key]);
    if (existing) return { ...requestView(existing), already_requested: true };
  }
  const courier = await one<{ pix_key: string | null; pix_key_type: string | null }>(db,
    'select pix_key, pix_key_type from public.couriers where id = $1',
    [courierId]);
  if (!courier?.pix_key) {
    throw new ApiError(422, 'missing_pix',
      'Ative sua chave Pix (seu CPF) antes de solicitar o saque.');
  }
  const parts = await requestableParts(db, courierId);
  const requestable = manualRequestableCents(parts);
  const amount = opts.amountCents != null && Number.isFinite(opts.amountCents)
    ? Math.trunc(opts.amountCents) : requestable;
  if (amount < cfg.woovi_withdraw_min_cents) {
    throw new ApiError(422, 'below_minimum',
      `Saque mínimo de R$ ${(cfg.woovi_withdraw_min_cents / 100).toFixed(2).replace('.', ',')}. `
      + 'Continue acumulando para liberar.');
  }
  if (amount > requestable) {
    throw new ApiError(422, 'insufficient_balance',
      'Valor acima do saldo disponível para saque.');
  }
  const fee = manualWithdrawFeeCents(cfg.woovi_withdraw_fee_cents);
  const net = Math.max(0, amount - fee);
  const row = await one<Record<string, unknown>>(db, `
    insert into public.manual_withdraw_requests
      (courier_id, amount_cents, fee_cents, pix_key_snapshot, idempotency_key,
       wallet_debited_at)
    values ($1, $2, $3, $4, $5, now())
    returning *`,
    [courierId, amount, fee,
     `${courier.pix_key_type ?? 'cpf'}:${courier.pix_key}`,
     key ?? `manual-withdraw:${courierId}:${Date.now()}:${amount}`]);
  // Carteira zera na hora: o bruto sai do disponível e fica só como
  // saque aguardando — não solicita de novo nem gasta duas vezes.
  const wallet = await one<{ available_cents: number }>(db,
    `update public.wallets
        set available_cents = available_cents - $2, updated_at = now()
      where courier_id = $1
      returning available_cents`,
    [courierId, amount]);
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, 'manual_withdraw.requested', 'manual_withdraw_requests', $2, $3::jsonb)`,
    [courierId, row!.id, JSON.stringify({
      amount_cents: amount, fee_cents: fee, net_cents: net,
      wallet_after_cents: num(wallet?.available_cents),
    })]);
  // Dono vê na hora: sem este aviso a solicitação ficava invisível
  // (bug relatado em 2026-12-18). Central + push, como no Pix.
  const me = await one<{ full_name: string }>(db,
    'select full_name from public.profiles where id = $1', [courierId]);
  const owners = await query<{ user_id: string }>(db,
    'select user_id from public.admin_members where active and is_superadmin');
  for (const o of owners) {
    await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
      [o.user_id, 'manual_withdraw_request', 'Saque solicitado',
       `${me?.full_name ?? 'Um motoboy'} solicitou saque de `
       + `R$ ${(net / 100).toFixed(2).replace('.', ',')} líquido via Pix `
       + `(bruto R$ ${(amount / 100).toFixed(2).replace('.', ',')} menos `
       + `R$ ${(fee / 100).toFixed(2).replace('.', ',')} da taxa do gateway). `
       + 'Veja em Admin › Solicitações Pix — prazo de até 3 horas.',
       JSON.stringify({ manual_withdraw_id: row!.id, courier_id: courierId })]);
  }
  return { ...requestView(row!), already_requested: false };
}

/** Motoboy cancela a própria solicitação ainda aguardando. */
export async function cancelManualWithdraw(db: Db, courierId: string, id: string) {
  const row = await one<Record<string, unknown>>(db, `
    update public.manual_withdraw_requests
       set status = 'cancelado', decided_at = now(), updated_at = now()
     where id = $1 and courier_id = $2 and status = 'aguardando'
     returning *`, [id, courierId]);
  if (!row) {
    throw new ApiError(409, 'not_cancellable',
      'Esta solicitação não está mais aguardando aprovação.');
  }
  // Valor que zerou a carteira na solicitação volta pra ela.
  if (row.wallet_debited_at != null) {
    await query(db,
      'update public.wallets set available_cents = available_cents + $2, updated_at = now() where courier_id = $1',
      [courierId, num(row.amount_cents)]);
  }
  return requestView(row);
}

/** Fila do Admin: aguardando primeiro, com chave Pix só aqui. */
export async function adminManualWithdrawView(db: Db) {
  const rows = await query<Record<string, unknown>>(db, `
    select r.*, p.full_name as courier_name, c.pix_key, c.pix_key_type,
           c.pix_holder_name
      from public.manual_withdraw_requests r
      join public.profiles p on p.id = r.courier_id
      join public.couriers c on c.id = r.courier_id
     order by (r.status = 'aguardando') desc, r.requested_at desc
     limit 100`);
  return rows.map((r) => ({
    ...requestView(r),
    courier_id: String(r.courier_id),
    courier_name: String(r.courier_name ?? ''),
    pix_key: (r.pix_key as string | null) ?? null,
    pix_key_type: (r.pix_key_type as string | null) ?? null,
    pix_holder_name: (r.pix_holder_name as string | null) ?? null,
  }));
}

/**
 * Admin aprova = Pix manual já enviado (líquido = bruto - taxa do
 * gateway). Debita o bruto da carteira, registra a taxa, lança no
 * extrato, audita e avisa. Repetir devolve already_decided sem
 * debitar de novo.
 */
export async function approveManualWithdraw(
  db: Db, id: string, actorId: string, note?: string | null,
) {
  const req = await one<Record<string, unknown>>(db,
    'select * from public.manual_withdraw_requests where id = $1 for update', [id]);
  if (!req) throw new ApiError(404, 'not_found', 'Solicitação não encontrada.');
  const courierId = String(req.courier_id);
  const amount = num(req.amount_cents);
  const fee = num(req.fee_cents ?? 100);
  const net = Math.max(0, amount - fee);
  if (req.status !== 'aguardando') {
    return { ...requestView(req), already_decided: true };
  }
  const wallet = await one<{ available_cents: number }>(db,
    'select available_cents from public.wallets where courier_id = $1 for update',
    [courierId]);
  // Solicitação nova já zerou a carteira ao solicitar: aprovar não
  // debita de novo. Antiga (sem wallet_debited_at) debita aqui.
  const alreadyDebited = req.wallet_debited_at != null;
  if (!alreadyDebited && num(wallet?.available_cents) < amount) {
    throw new ApiError(422, 'insufficient_wallet',
      'O saldo atual do motoboy é menor que o saque solicitado '
      + '(parte pode ter sido usada na mensalidade). Confira antes de aprovar.');
  }
  if (!alreadyDebited) {
    await query(db,
      'update public.wallets set available_cents = available_cents - $2, updated_at = now() where courier_id = $1',
      [courierId, amount]);
  }
  await query(db, `
    insert into public.financial_transactions(
      courier_id, kind, amount_cents, bucket, available_at, released_at,
      idempotency_key, description)
    values ($1, 'payout', $2, 'available', now(), now(), $3,
            'Saque solicitado via Pix (manual)')
    on conflict (idempotency_key) do nothing`,
    [courierId, amount, `manual_withdraw_tx:${id}`]);
  const row = await one<Record<string, unknown>>(db, `
    update public.manual_withdraw_requests
       set status = 'aprovado', decided_at = now(), decided_by = $2,
           decision_note = $3, updated_at = now()
     where id = $1 and status = 'aguardando'
     returning *`,
    [id, actorId, note?.trim() ? note.trim().slice(0, 300) : null]);
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, 'manual_withdraw.approved', 'manual_withdraw_requests', $2, $3::jsonb)`,
    [actorId, id, JSON.stringify({
      courier_id: courierId, amount_cents: amount, fee_cents: fee,
      net_cents: net,
      wallet_after_cents: num(wallet?.available_cents) - (alreadyDebited ? 0 : amount),
    })]);
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [courierId, 'payout_done', 'Saque enviado',
     `Seu saque de R$ ${(net / 100).toFixed(2).replace('.', ',')} foi enviado via Pix (bruto R$ ${(amount / 100).toFixed(2).replace('.', ',')} menos R$ ${(fee / 100).toFixed(2).replace('.', ',')} da taxa do gateway).`,
     JSON.stringify({ manual_withdraw_id: id }), `manual-withdraw-done:${id}`]);
  return { ...requestView(row!), already_decided: false };
}

/** Admin recusa: valor volta a ficar solicitável, motoboy é avisado. */
export async function rejectManualWithdraw(
  db: Db, id: string, actorId: string, note?: string | null,
) {
  const row = await one<Record<string, unknown>>(db, `
    update public.manual_withdraw_requests
       set status = 'recusado', decided_at = now(), decided_by = $2,
           decision_note = $3, updated_at = now()
     where id = $1 and status = 'aguardando'
     returning *`,
    [id, actorId, note?.trim() ? note.trim().slice(0, 300) : null]);
  if (!row) {
    const existing = await one<Record<string, unknown>>(db,
      'select * from public.manual_withdraw_requests where id = $1', [id]);
    if (!existing) throw new ApiError(404, 'not_found', 'Solicitação não encontrada.');
    return { ...requestView(existing), already_decided: true };
  }
  // Valor que zerou a carteira na solicitação volta pra ela.
  if (row.wallet_debited_at != null) {
    await query(db,
      'update public.wallets set available_cents = available_cents + $2, updated_at = now() where courier_id = $1',
      [String(row.courier_id), num(row.amount_cents)]);
  }
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, 'manual_withdraw.rejected', 'manual_withdraw_requests', $2, $3::jsonb)`,
    [actorId, id, JSON.stringify({
      courier_id: String(row.courier_id), amount_cents: num(row.amount_cents),
      note: note ?? null,
    })]);
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [String(row.courier_id), 'payout_rejected', 'Saque não aprovado',
     'Sua solicitação de saque não foi aprovada. O valor continua no seu saldo'
     + (note?.trim() ? `: ${note.trim().slice(0, 200)}` : '.'),
     JSON.stringify({ manual_withdraw_id: id }), `manual-withdraw-rejected:${id}`]);
  return { ...requestView(row), already_decided: false };
}
