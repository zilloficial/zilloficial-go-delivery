import { asaasEnvironment, env, infinitepayConfigured, wooviEnabled, wooviKeyConfigured } from './config';
import { one, query, type Db } from './db';
import { ApiError } from './errors';

/**
 * Monetização GOLEVA — núcleo de configuração.
 *
 * Dois receitas do novo modelo: mensalidade do entregador e taxa de
 * serviço na recarga do lojista. O modelo novo nasce PRONTO PARA ATIVAÇÃO:
 * o padrão é o funcionamento atual (1 = comissão por corrida, com o
 * platform_fee_bps vigente preservado) até o Super Admin ativar outro
 * modelo deliberadamente. Modelos:
 *   1 comissão · 2 assinatura · 3 híbrido · 4 GO
 *   (mensalidade + taxa de recarga + zero comissão)
 * Toggles individuais valem por cima do preset do modelo. Toda alteração
 * vira uma nova versão (auditoria antes/depois/motivo + restaurar
 * anterior), sem tocar saldos, transações ou assinaturas já pagas.
 * Valores monetários sempre em CENTAVOS (inteiros), calculados no backend.
 */

export type MonetizationModel = 1 | 2 | 3 | 4;

export interface MonetizationConfig {
  model: MonetizationModel;
  plan_name: string;
  subscriptions_enabled: boolean;
  commission_enabled: boolean;
  recharge_fee_enabled: boolean;
  trial_enabled: boolean;
  /** Dias de período gratuito: configurável pelo admin (1..3650); 30 é só o padrão inicial. */
  trial_days: number;
  coupons_enabled: boolean;
  bonuses_enabled: boolean;
  auto_renew_enabled: boolean;
  delinquency_block_enabled: boolean;
  subscription_price_cents: number;
  grace_days: number;
  commission_bps: number;
  custom_min_cents: number;
  custom_max_cents: number | null;
  /** Recebimento InfinitePay (Admin liga/desliga; efeito imediato). */
  infinitepay_enabled: boolean;
  infinitepay_recharges_enabled: boolean;
  infinitepay_subscription_enabled: boolean;
  /** Dia de fechamento do ciclo de repasse (0=domingo..6=sábado; 1=segunda). */
  payout_close_weekday: number;
  /** Quem recebe a recarga do lojista (mensalidade é sempre InfinitePay). */
  recharge_provider: 'infinitepay' | 'woovi';
  /** Saque da subconta Woovi: fechamento semanal, a qualquer hora, ou os dois. */
  woovi_withdraw_mode: 'weekly' | 'anytime' | 'both';
  /** Quem paga a taxa do saque Woovi (vista: R$ 1 por saque). */
  woovi_withdraw_fee_policy: 'platform' | 'courier' | 'one_free_weekly';
  woovi_withdraw_fee_cents: number;
  woovi_withdraw_min_cents: number;
  version: number;
}

export const MODEL_NAMES: Record<MonetizationModel, string> = {
  1: 'commission', 2: 'subscription', 3: 'hybrid', 4: 'go',
};
export function modelName(model: MonetizationModel): string { return MODEL_NAMES[model]; }
export function parseModel(v: unknown): MonetizationModel | undefined {
  if (v === 1 || v === '1' || v === 'commission') return 1;
  if (v === 2 || v === '2' || v === 'subscription') return 2;
  if (v === 3 || v === '3' || v === 'hybrid') return 3;
  if (v === 4 || v === '4' || v === 'go') return 4;
  return undefined;
}

export const MODEL_LABELS: Record<number, string> = {
  1: 'Comissão por corrida',
  2: 'Assinatura do entregador',
  3: 'Híbrido (assinatura + comissão + taxa de recarga)',
  4: 'GOLEVA (mensalidade + taxa de recarga, zero comissão)',
};

/** Preset de toggles de cada modelo (toggles explícitos do admin vencem). */
export const MODEL_PRESETS: Record<MonetizationModel, Partial<MonetizationConfig>> = {
  1: {
    subscriptions_enabled: false, commission_enabled: true, recharge_fee_enabled: false,
    auto_renew_enabled: false,
  },
  2: {
    subscriptions_enabled: true, commission_enabled: false, recharge_fee_enabled: false,
    auto_renew_enabled: true,
  },
  3: {
    subscriptions_enabled: true, commission_enabled: true, recharge_fee_enabled: true,
    auto_renew_enabled: true,
  },
  4: {
    subscriptions_enabled: true, commission_enabled: false, recharge_fee_enabled: true,
    auto_renew_enabled: true,
  },
};

const CONFIG_COLS = `model, plan_name, subscriptions_enabled, commission_enabled,
  recharge_fee_enabled, trial_enabled, trial_days, coupons_enabled, bonuses_enabled,
  auto_renew_enabled, delinquency_block_enabled, subscription_price_cents, grace_days,
  commission_bps, custom_min_cents, custom_max_cents,
  infinitepay_enabled, infinitepay_recharges_enabled, infinitepay_subscription_enabled,
  payout_close_weekday, recharge_provider, woovi_withdraw_mode,
  woovi_withdraw_fee_policy, woovi_withdraw_fee_cents, woovi_withdraw_min_cents, version`;

function mapConfig(row: Record<string, unknown>): MonetizationConfig {
  return {
    model: Number(row.model) as MonetizationModel,
    plan_name: String(row.plan_name ?? 'GOLEVA Entregador'),
    subscriptions_enabled: row.subscriptions_enabled === true,
    commission_enabled: row.commission_enabled === true,
    recharge_fee_enabled: row.recharge_fee_enabled === true,
    trial_enabled: row.trial_enabled === true,
    trial_days: Number(row.trial_days),
    coupons_enabled: row.coupons_enabled === true,
    bonuses_enabled: row.bonuses_enabled === true,
    auto_renew_enabled: row.auto_renew_enabled === true,
    delinquency_block_enabled: row.delinquency_block_enabled === true,
    subscription_price_cents: Number(row.subscription_price_cents),
    grace_days: Number(row.grace_days),
    commission_bps: Number(row.commission_bps),
    custom_min_cents: Number(row.custom_min_cents),
    custom_max_cents: row.custom_max_cents == null ? null : Number(row.custom_max_cents),
    // Snapshots anteriores à migration 0025 não têm os toggles: padrão ligado.
    infinitepay_enabled: row.infinitepay_enabled !== false,
    infinitepay_recharges_enabled: row.infinitepay_recharges_enabled !== false,
    infinitepay_subscription_enabled: row.infinitepay_subscription_enabled !== false,
    // Snapshots anteriores à migration 0026: padrão segunda-feira.
    payout_close_weekday: Number.isInteger(Number(row.payout_close_weekday))
      && Number(row.payout_close_weekday) >= 0 && Number(row.payout_close_weekday) <= 6
      ? Number(row.payout_close_weekday) : 1,
    // Snapshots anteriores à migration 0042: padrão InfinitePay.
    recharge_provider: row.recharge_provider === 'woovi' ? 'woovi' : 'infinitepay',
    woovi_withdraw_mode: row.woovi_withdraw_mode === 'anytime' || row.woovi_withdraw_mode === 'both'
      ? row.woovi_withdraw_mode : 'weekly',
    woovi_withdraw_fee_policy: row.woovi_withdraw_fee_policy === 'platform'
      || row.woovi_withdraw_fee_policy === 'one_free_weekly'
      ? row.woovi_withdraw_fee_policy : 'courier',
    woovi_withdraw_fee_cents: Number.isFinite(Number(row.woovi_withdraw_fee_cents))
      ? Number(row.woovi_withdraw_fee_cents) : 100,
    woovi_withdraw_min_cents: Number.isFinite(Number(row.woovi_withdraw_min_cents))
      ? Number(row.woovi_withdraw_min_cents) : 15000,
    version: Number(row.version),
  };
}

export async function getMonetizationConfig(db: Db): Promise<MonetizationConfig> {
  const row = await one<Record<string, unknown>>(db,
    `select ${CONFIG_COLS} from public.monetization_config where id = 1`);
  if (!row) {
    throw new ApiError(503, 'integration_not_configured', 'Configuração de monetização ausente.');
  }
  return mapConfig(row);
}

/** Comissão efetiva por corrida em bps (0 fora dos modelos com comissão). */
export function effectiveCommissionBps(cfg: MonetizationConfig): number {
  return cfg.commission_enabled ? cfg.commission_bps : 0;
}

/**
 * Modo de pagamentos de TESTE (nunca em produção): com GO_TEST_PAYMENTS=1
 * as cobranças nascem pendentes com provider 'test' e só confirmam pelo
 * webhook autenticado simulado. Sem a variável e sem chave Asaas, cobrar
 * responde 503 integration_not_configured — nada é fingido.
 */
export function testPaymentsEnabled(): boolean {
  // Nunca em produção, mesmo se a variável vazar para o ambiente real:
  // cobrança de teste confirmada por webhook viraria crédito/mês grátis.
  return env('GO_TEST_PAYMENTS') === '1' && asaasEnvironment() !== 'production'
    && ['dev', 'development', 'test', 'staging'].includes((env('GO_ENV') ?? '').toLowerCase());
}

export function gatewayReady(): boolean {
  return infinitepayConfigured() || testPaymentsEnabled();
}

export function gatewayNotConfiguredError(): ApiError {
  return new ApiError(503, 'integration_not_configured',
    'Pagamentos online ainda não configurados: conecte a InfinitePay no servidor para liberar Pix e cartão.');
}

export type PaymentKind = 'recharge' | 'subscription';

/** Toggle efetivo da InfinitePay para o fluxo (geral + específico). */
export function infinitepayEnabledFor(cfg: MonetizationConfig, kind: PaymentKind): boolean {
  return cfg.infinitepay_enabled
    && (kind === 'recharge' ? cfg.infinitepay_recharges_enabled : cfg.infinitepay_subscription_enabled);
}

/**
 * Quem cobra recarga/assinatura: InfinitePay quando configurada e ligada;
 * modo de teste local sem InfinitePay; senão erro honesto (503 sem config,
 * 409 desligado pelo Admin) — nunca cai silenciosamente para outro gateway
 * nem finge cobrança. Desligado só bloqueia link NOVO: link já gerado paga
 * e o webhook credita normalmente.
 */
export function assertCanCharge(
  cfg: MonetizationConfig, kind: PaymentKind,
): 'infinitepay' | 'woovi' | 'test' {
  // Recarga na Woovi só com o provedor selecionado pelo Admin E a
  // integração ligada no servidor (flag + AppID). Sem isso, erro
  // honesto — nunca cai para outro gateway em silêncio. A mensalidade
  // do motoboy continua sempre na InfinitePay (decisão do dono).
  if (kind === 'recharge' && cfg.recharge_provider === 'woovi') {
    if (!wooviKeyConfigured()) {
      throw new ApiError(503, 'integration_not_configured',
        'Woovi selecionada para recargas, mas sem WOOVI_APP_ID no servidor.');
    }
    if (!wooviEnabled()) {
      throw new ApiError(409, 'payments_disabled',
        'Recargas pela Woovi estão desligadas no servidor (WOOVI_ENABLED).');
    }
    return 'woovi';
  }
  if (infinitepayConfigured()) {
    if (!infinitepayEnabledFor(cfg, kind)) {
      throw new ApiError(409, 'payments_disabled',
        kind === 'recharge'
          ? 'Recargas pela InfinitePay estão desligadas no momento.'
          : 'A cobrança da mensalidade pela InfinitePay está desligada no momento.');
    }
    return 'infinitepay';
  }
  if (testPaymentsEnabled()) return 'test';
  throw gatewayNotConfiguredError();
}

export interface SaveConfigResult {
  config: MonetizationConfig;
  before: MonetizationConfig;
  /** Entregadores aprovados que ganharam assinatura/período grátis na ativação. */
  activated_couriers: number;
}

/**
 * Salva a configuração como nova versão (auditoria antes/depois/motivo).
 * Troca de modelo aplica o preset nos toggles não informados; toggles
 * explícitos sempre vencem. Ativar mensalidades concede a assinatura
 * (período grátis quando ligado e ainda não usado) a quem já estava
 * aprovado, sem retroatividade. Não toca saldos/transações/assinaturas
 * pagas. Pressupõe transação com o admin autenticado (app.user_id).
 */
export async function saveMonetizationConfig(
  db: Db,
  patch: Partial<MonetizationConfig>,
  opts: { actorId: string; reason?: string | null; action?: string },
): Promise<SaveConfigResult> {
  const beforeRow = await one<Record<string, unknown>>(db,
    `select ${CONFIG_COLS} from public.monetization_config where id = 1 for update`);
  if (!beforeRow) throw new ApiError(503, 'integration_not_configured', 'Configuração de monetização ausente.');
  const before = mapConfig(beforeRow);

  const preset = patch.model != null && patch.model !== before.model
    ? MODEL_PRESETS[patch.model] : {};
  const next: MonetizationConfig = { ...before, ...preset, ...patch, version: before.version + 1 };

  if (![1, 2, 3, 4].includes(next.model)) {
    throw new ApiError(400, 'invalid_model', 'Modelo inválido: use 1 (comissão), 2 (assinatura), 3 (híbrido) ou 4 (GOLEVA).');
  }
  if (!Number.isInteger(next.trial_days) || next.trial_days < 1 || next.trial_days > 3650) {
    throw new ApiError(400, 'invalid_trial_days', 'Período gratuito: informe de 1 a 3650 dias.');
  }
  if (!Number.isInteger(next.grace_days) || next.grace_days < 0 || next.grace_days > 365) {
    throw new ApiError(400, 'invalid_grace_days', 'Tolerância: informe de 0 a 365 dias.');
  }
  if (next.subscription_price_cents < 0 || next.commission_bps < 0 || next.commission_bps > 10000) {
    throw new ApiError(400, 'invalid_body', 'Valores de monetização inválidos.');
  }
  if (!Number.isInteger(next.payout_close_weekday)
      || next.payout_close_weekday < 0 || next.payout_close_weekday > 6) {
    throw new ApiError(400, 'invalid_payout_close_weekday',
      'Dia de fechamento do repasse: use 0 (domingo) a 6 (sábado).');
  }
  if (next.recharge_provider !== 'infinitepay' && next.recharge_provider !== 'woovi') {
    throw new ApiError(400, 'invalid_recharge_provider',
      'Provedor de recarga inválido: use infinitepay ou woovi.');
  }
  if (!['weekly', 'anytime', 'both'].includes(next.woovi_withdraw_mode)
    || !['platform', 'courier', 'one_free_weekly'].includes(next.woovi_withdraw_fee_policy)
    || next.woovi_withdraw_fee_cents < 0 || next.woovi_withdraw_min_cents < 0) {
    throw new ApiError(400, 'invalid_woovi_withdraw_config',
      'Configuração de saque Woovi inválida (modo, taxa ou mínimo).');
  }
  if (next.custom_max_cents != null && next.custom_max_cents < next.custom_min_cents) {
    throw new ApiError(400, 'invalid_body', 'Valor máximo da recarga personalizada menor que o mínimo.');
  }

  await query(db,
    `update public.monetization_config set
       model = $1, plan_name = $2, subscriptions_enabled = $3, commission_enabled = $4,
       recharge_fee_enabled = $5, trial_enabled = $6, trial_days = $7, coupons_enabled = $8,
       bonuses_enabled = $9, auto_renew_enabled = $10, delinquency_block_enabled = $11,
       subscription_price_cents = $12, grace_days = $13, commission_bps = $14,
       custom_min_cents = $15, custom_max_cents = $16,
       infinitepay_enabled = $17, infinitepay_recharges_enabled = $18,
       infinitepay_subscription_enabled = $19, payout_close_weekday = $20,
       recharge_provider = $21, woovi_withdraw_mode = $22,
       woovi_withdraw_fee_policy = $23, woovi_withdraw_fee_cents = $24,
       woovi_withdraw_min_cents = $25,
       version = $26, updated_by = $27, updated_at = now()
     where id = 1`,
    [next.model, next.plan_name, next.subscriptions_enabled, next.commission_enabled,
     next.recharge_fee_enabled, next.trial_enabled, next.trial_days, next.coupons_enabled,
     next.bonuses_enabled, next.auto_renew_enabled, next.delinquency_block_enabled,
     next.subscription_price_cents, next.grace_days, next.commission_bps,
     next.custom_min_cents, next.custom_max_cents,
     next.infinitepay_enabled, next.infinitepay_recharges_enabled,
     next.infinitepay_subscription_enabled, next.payout_close_weekday,
     next.recharge_provider, next.woovi_withdraw_mode,
     next.woovi_withdraw_fee_policy, next.woovi_withdraw_fee_cents,
     next.woovi_withdraw_min_cents,
     next.version, opts.actorId]);

  const snapshot = (c: MonetizationConfig) => JSON.stringify(c);
  await query(db,
    `insert into public.monetization_config_versions(version, config, previous_config, reason, actor_id)
     values ($1, $2::jsonb, $3::jsonb, $4, $5)`,
    [next.version, snapshot(next), snapshot(before), opts.reason ?? null, opts.actorId]);
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, 'monetization_config', '1', $3::jsonb)`,
    [opts.actorId, opts.action ?? 'monetization.config_update',
     JSON.stringify({ before, after: next, reason: opts.reason ?? null })]);

  // Espelho legado da Dinâmica (telas antigas leem app_settings).
  for (const [key, value] of [
    ['courier_subscription_cents', next.subscription_price_cents],
    ['courier_trial_enabled', next.trial_enabled ? 1 : 0],
    ['courier_trial_days', next.trial_days],
  ] as const) {
    await query(db,
      `insert into public.app_settings(key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [key, JSON.stringify(value)]);
  }

  // Preço novo vale para as próximas renovações (períodos pagos intactos).
  if (next.subscription_price_cents !== before.subscription_price_cents
      || next.plan_name !== before.plan_name) {
    await query(db,
      `update public.courier_subscriptions
          set price_cents = $1, plan_name = $2, updated_at = now()`,
      [next.subscription_price_cents, next.plan_name]);
  }

  // Comissão configurada espelha na tarifa vigente (histórico de pricing).
  if (next.commission_bps !== before.commission_bps) {
    const pricing = await one<Record<string, number>>(db,
      'select * from public.pricing_settings where active');
    if (pricing) {
      await query(db, 'select public.admin_update_pricing($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [pricing.base_fare_cents, pricing.included_distance_m, pricing.per_km_cents,
         next.commission_bps, 'Monetização: comissão configurada',
         pricing.tier1_km ?? 14, pricing.tier1_per_km_cents ?? pricing.per_km_cents,
         pricing.tier2_per_km_cents ?? 150, pricing.max_fare_cents ?? 1500]);
    }
  }

  // Ativação das mensalidades: já aprovados ganham a assinatura agora
  // (período grátis configurado, sem retroativo; 1 por CPF/conta).
  let activated = 0;
  if (!before.subscriptions_enabled && next.subscriptions_enabled) {
    const couriers = await query<{ id: string }>(db,
      `select c.id from public.couriers c
        join public.profiles p on p.id = c.id and p.deleted_at is null
       where c.approval_status = 'approved'
         and not exists (select 1 from public.courier_subscriptions s where s.courier_id = c.id)`);
    for (const c of couriers) {
      const row = await one(db, 'select * from public.ensure_courier_subscription($1)', [c.id]);
      if (row) activated++;
    }
  }

  return { config: next, before, activated_couriers: activated };
}


export interface RestoreConfigResult extends SaveConfigResult {
  restored_from_version: number;
}

/**
 * Restaura o modelo/configuração anterior como uma NOVA versão (o
 * histórico fica intacto e restaurar de novo desfaz a restauração).
 * Não toca saldos, transações nem assinaturas pagas; se a restauração
 * religar as mensalidades, quem nunca teve assinatura ganha o período
 * grátis configurado (regra da ativação em saveMonetizationConfig).
 */
export async function restorePreviousMonetizationConfig(
  db: Db,
  opts: { actorId: string; reason: string },
): Promise<RestoreConfigResult> {
  const current = await getMonetizationConfig(db);
  const row = await one<{ version: number; config: Record<string, unknown>; previous_config: Record<string, unknown> | null }>(db,
    `select version, config, previous_config from public.monetization_config_versions
      where version <= $1 order by version desc limit 1`, [current.version]);
  const snapshot = row?.previous_config ?? null;
  if (!row || !snapshot) {
    throw new ApiError(409, 'no_previous_config',
      'Ainda não há modelo anterior para restaurar.');
  }
  const previous = mapConfig(snapshot);
  const { version: _ignored, ...patch } = previous;
  const result = await saveMonetizationConfig(db, patch, {
    actorId: opts.actorId, reason: opts.reason, action: 'monetization.config_restore',
  });
  return { ...result, restored_from_version: row.version - 1 };
}

/** Configuração anterior (para o painel mostrar o que será restaurado). */
export async function previousMonetizationConfig(db: Db): Promise<MonetizationConfig | null> {
  const current = await getMonetizationConfig(db);
  const row = await one<{ previous_config: Record<string, unknown> | null }>(db,
    `select previous_config from public.monetization_config_versions
      where version <= $1 order by version desc limit 1`, [current.version]);
  return row?.previous_config ? mapConfig(row.previous_config) : null;
}

/** Visão pública/contrato da configuração (sem dados internos). */
export function publicConfigView(cfg: MonetizationConfig) {
  return {
    model: modelName(cfg.model),
    model_id: cfg.model,
    model_label: MODEL_LABELS[cfg.model],
    toggles: {
      subscriptions: cfg.subscriptions_enabled,
      commission: cfg.commission_enabled,
      recharge_fee: cfg.recharge_fee_enabled,
      trial: cfg.trial_enabled,
      coupons: cfg.coupons_enabled,
      bonuses: cfg.bonuses_enabled,
      auto_renew: cfg.auto_renew_enabled,
      delinquency_block: cfg.delinquency_block_enabled,
      infinitepay: cfg.infinitepay_enabled,
      infinitepay_recharges: cfg.infinitepay_recharges_enabled,
      infinitepay_subscription: cfg.infinitepay_subscription_enabled,
    },
    version: cfg.version,
    plan_name: cfg.plan_name,
    subscriptions_enabled: cfg.subscriptions_enabled,
    commission_enabled: cfg.commission_enabled,
    recharge_fee_enabled: cfg.recharge_fee_enabled,
    trial_enabled: cfg.trial_enabled,
    trial_days: cfg.trial_days,
    coupons_enabled: cfg.coupons_enabled,
    bonuses_enabled: cfg.bonuses_enabled,
    auto_renew_enabled: cfg.auto_renew_enabled,
    delinquency_block_enabled: cfg.delinquency_block_enabled,
    subscription_price_cents: cfg.subscription_price_cents,
    grace_days: cfg.grace_days,
    commission_bps: cfg.commission_bps,
    custom_min_cents: cfg.custom_min_cents,
    // Sem teto configurado: número alto para as telas; flag diz a verdade.
    custom_max_cents: cfg.custom_max_cents ?? 100_000_000,
    custom_max_unlimited: cfg.custom_max_cents == null,
    infinitepay_enabled: cfg.infinitepay_enabled,
    infinitepay_recharges_enabled: cfg.infinitepay_recharges_enabled,
    infinitepay_subscription_enabled: cfg.infinitepay_subscription_enabled,
    payout_close_weekday: cfg.payout_close_weekday,
  };
}
