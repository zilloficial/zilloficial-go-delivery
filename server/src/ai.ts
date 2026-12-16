import crypto from 'node:crypto';

/**
 * Porta única de IA do GO Delivery — DESLIGADA por padrão.
 *
 * Hoje o app não tem nenhuma chamada paga de IA. Este módulo é o único
 * caminho permitido quando o dono decidir ligar um provedor: toda chamada
 * passa por sessão+permissão, limite por minuto, cache isolado, reserva
 * atômica do custo máximo (teto diário/mensal e cotas) e registro de gasto
 * sem gravar mensagens. Sem provedor configurado no servidor, nada chama.
 * Chaves só em variáveis protegidas do servidor — nunca no front/logs.
 */

export interface AiControls {
  enabled: boolean;
  paused: boolean;
  dailyBudgetCents: number;   // 0 = sem orçamento = bloqueia
  monthlyBudgetCents: number; // 0 = sem orçamento = bloqueia
  userDailyCalls: number;
  userDailyCents: number;     // 0 = sem cota de custo por usuário
  companyDailyCents: number;  // 0 = sem cota de custo por empresa
  perMinute: number;
  maxInputChars: number;
  maxOutputTokens: number;
  cacheTtlS: number;
  allowExpensiveModel: boolean;
}

export const AI_DEFAULT_CONTROLS: AiControls = {
  enabled: false, paused: true,
  dailyBudgetCents: 0, monthlyBudgetCents: 0,
  userDailyCalls: 20, userDailyCents: 0, companyDailyCents: 0,
  perMinute: 5, maxInputChars: 8000, maxOutputTokens: 800,
  cacheTtlS: 3600, allowExpensiveModel: false,
};

/** Valores SUGERIDOS para começar (não são os configurados). */
export const AI_SUGGESTED = {
  daily_budget_cents: 500, monthly_budget_cents: 5000,
  user_daily_calls: 20, user_daily_cents: 100, company_daily_cents: 300,
  per_minute: 5,
};

export function parseAiControls(raw: unknown): AiControls {
  const r = (raw ?? {}) as Record<string, unknown>;
  const num = (k: string, d: number) => {
    const v = Number(r[k]); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : d;
  };
  return {
    enabled: r.enabled === true,
    paused: r.paused !== false,
    dailyBudgetCents: num('daily_budget_cents', 0),
    monthlyBudgetCents: num('monthly_budget_cents', 0),
    userDailyCalls: num('user_daily_calls', 20),
    userDailyCents: num('user_daily_cents', 0),
    companyDailyCents: num('company_daily_cents', 0),
    perMinute: Math.max(1, num('per_minute', 5)),
    maxInputChars: Math.max(1, num('max_input_chars', 8000)),
    maxOutputTokens: Math.max(1, num('max_output_tokens', 800)),
    cacheTtlS: num('cache_ttl_s', 3600),
    allowExpensiveModel: r.allow_expensive_model === true,
  };
}

/** Modelos por regra do servidor: o econômico é o padrão; o caro só com
 *  regra explícita (allow_expensive_model) e saldo reservado suficiente.
 *  Preços em centavos de BRL por 1 mil tokens — sem preço, bloqueia. */
export const AI_MODELS = {
  economico: { inputCentsPer1k: 10, outputCentsPer1k: 30, expensive: false },
  avancado: { inputCentsPer1k: 150, outputCentsPer1k: 450, expensive: true },
} as const;
export type AiModel = keyof typeof AI_MODELS;

export interface AiTask {
  model: AiModel;
  /** Custo máximo reservado por chamada, em centavos. */
  maxCostCents: number;
  maxOutputTokens: number;
  maxRetries: number;
  maxToolCalls: number;
  timeoutMs: number;
  cacheable: boolean;
  /** Crédito gratuito exige e-mail confirmado. */
  freeCredit: boolean;
  contentVersion: string;
}

/** Registro de tarefas no servidor — o cliente nunca escolhe modelo/preço. */
export const AI_TASKS: Record<string, AiTask> = {
  // Tarefa de exemplo/teste do provedor simulado (custo máximo R$ 0,70).
  simulado: {
    model: 'economico', maxCostCents: 70, maxOutputTokens: 800,
    maxRetries: 1, maxToolCalls: 0, timeoutMs: 15000,
    cacheable: true, freeCredit: true, contentVersion: 'v1',
  },
};

export interface AiIdentity {
  userId: string | null;      // null = identidade de serviço autorizada
  companyId: string;
  permission: string;         // papel/permissão da sessão validada
  emailConfirmed: boolean;
  ip: string;
}

export interface AiProviderResult { text: string; inputTokens: number; outputTokens: number }
export interface AiProvider {
  name: string;
  call(input: { model: AiModel; prompt: string; maxOutputTokens: number; timeoutMs: number }): Promise<AiProviderResult>;
}

/** Provedor simulado: só para testes/desenvolvimento, nunca cobra. */
export class SimulatedAiProvider implements AiProvider {
  name = 'simulated';
  calls = 0;
  failNext = false;
  async call(input: { model: AiModel; prompt: string }): Promise<AiProviderResult> {
    this.calls += 1;
    if (this.failNext) { this.failNext = false; throw new Error('provider_unavailable'); }
    return {
      text: `resposta simulada (${input.model})`,
      inputTokens: estimateTokens(input.prompt),
      outputTokens: 20,
    };
  }
}

export type ReserveResult = 'ok' | 'no_budget' | 'budget_exceeded' | 'quota_exceeded';

export interface AiStore {
  getControls(): Promise<AiControls>;
  /** Reserva atômica: em produção é a função SQL ai_reserve (advisory lock). */
  reserve(r: {
    operationId: string; identity: AiIdentity; task: string; model: AiModel;
    reservedCents: number; controls: AiControls;
  }): Promise<ReserveResult>;
  settle(operationId: string, actualCents: number, inputTokens: number, outputTokens: number, uncertain: boolean): Promise<void>;
  spentTodayCents(): Promise<number>;
  cacheGet(key: string): Promise<unknown | null>;
  cacheSet(key: string, identity: AiIdentity, model: AiModel, version: string, response: unknown, ttlS: number): Promise<void>;
  /** Limite por minuto compartilhado entre instâncias (banco em produção). */
  rateHit(key: string, maxPerMinute: number): Promise<boolean>;
  /** Um alerta por faixa/período: true só para quem reivindicou o envio. */
  claimAlert(period: string, threshold: number, spentCents: number, budgetCents: number): Promise<boolean>;
  alertResult(period: string, threshold: number, sent: boolean, error?: string): Promise<void>;
}

export class AiError extends Error {
  constructor(public status: number, public code: string, message: string, public retryAfterS?: number) {
    super(message);
  }
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Próxima meia-noite em America/Cuiaba (UTC-4, sem horário de verão). */
export function quotaRenewsAt(now = new Date()): string {
  const cuiaba = new Date(now.getTime() - 4 * 3600_000);
  const next = new Date(Date.UTC(cuiaba.getUTCFullYear(), cuiaba.getUTCMonth(), cuiaba.getUTCDate() + 1, 4));
  return next.toISOString();
}

export function aiCacheKey(identity: AiIdentity, model: AiModel, version: string, prompt: string): string {
  const hash = crypto.createHash('sha256').update(prompt).digest('hex');
  return [identity.companyId, identity.userId ?? 'service', identity.permission, model, version, hash].join('|');
}

export function alertThresholds(spentCents: number, budgetCents: number): number[] {
  if (budgetCents <= 0) return [];
  const pct = (spentCents / budgetCents) * 100;
  return [50, 80, 100].filter((t) => pct >= t);
}

export async function runAi(deps: {
  store: AiStore;
  provider: AiProvider | null;
  notifyAdmin?: (threshold: number, spentCents: number, budgetCents: number) => Promise<void>;
  tasks?: Record<string, AiTask>;
}, identity: AiIdentity, input: { task: string; prompt: string; attachmentsBytes?: number }) {
  const controls = await deps.store.getControls();
  // Desligamento de emergência e porta desligada: nenhuma chamada chega
  // ao provedor, inclusive filas e novas tentativas (todas passam aqui).
  if (!controls.enabled || controls.paused || !deps.provider) {
    throw new AiError(503, 'ai_disabled', 'A IA está desligada ou pausada pelo administrador.');
  }
  if (!identity.permission) {
    throw new AiError(403, 'ai_forbidden', 'Sem permissão para usar IA.');
  }
  const task = (deps.tasks ?? AI_TASKS)[input.task];
  if (!task) throw new AiError(400, 'ai_unknown_task', 'Tarefa de IA não cadastrada no servidor.');
  if (task.freeCredit && !identity.emailConfirmed) {
    throw new AiError(403, 'email_unconfirmed', 'Confirme seu e-mail antes de usar créditos de IA.');
  }
  // Tamanho da entrada: mensagem + anexos + contexto inteiro.
  const prompt = input.prompt ?? '';
  if (prompt.length > controls.maxInputChars || (input.attachmentsBytes ?? 0) > 1024 * 1024) {
    throw new AiError(400, 'ai_input_too_large',
      `Entrada acima do limite (${controls.maxInputChars} caracteres). Reduza o texto ou os anexos.`);
  }
  const price = AI_MODELS[task.model];
  if (!price || task.maxCostCents <= 0) {
    throw new AiError(503, 'ai_no_price', 'Sem preço configurado para esta tarefa; chamada bloqueada.');
  }
  if (price.expensive && !controls.allowExpensiveModel) {
    throw new AiError(403, 'ai_expensive_blocked', 'Modelo caro não autorizado pela regra do servidor.');
  }
  // Cache isolado por empresa/usuário/permissão + modelo + versão.
  const cacheKey = aiCacheKey(identity, task.model, task.contentVersion, prompt);
  if (task.cacheable) {
    const hit = await deps.store.cacheGet(cacheKey);
    if (hit) return { ...(hit as object), cached: true };
  }
  // Limite por minuto por usuário (IP como sinal complementar).
  const rateKey = identity.userId ? `ai:user:${identity.userId}` : `ai:service:${identity.companyId}`;
  if (!(await deps.store.rateHit(rateKey, controls.perMinute))
      || !(await deps.store.rateHit(`ai:ip:${identity.ip}`, controls.perMinute * 4))) {
    throw new AiError(429, 'ai_rate_limited', 'Muitas chamadas de IA. Aguarde e tente de novo.', 60);
  }
  // Reserva atômica do custo máximo ANTES da chamada.
  const operationId = crypto.randomUUID();
  const reserved = await deps.store.reserve({
    operationId, identity, task: input.task, model: task.model,
    reservedCents: task.maxCostCents, controls,
  });
  if (reserved === 'no_budget') {
    throw new AiError(503, 'ai_no_budget', 'Sem orçamento de IA configurado; chamada bloqueada.');
  }
  if (reserved === 'budget_exceeded') {
    throw new AiError(402, 'ai_budget_exceeded', 'Teto de gastos de IA atingido neste período.');
  }
  if (reserved === 'quota_exceeded') {
    throw new AiError(429, 'ai_quota_exceeded',
      `Cota diária de IA atingida. Renova em ${quotaRenewsAt()}.`, 3600);
  }
  let result: AiProviderResult;
  try {
    result = await deps.provider.call({
      model: task.model, prompt,
      maxOutputTokens: Math.min(task.maxOutputTokens, controls.maxOutputTokens),
      timeoutMs: task.timeoutMs,
    });
  } catch {
    // Cobrança incerta: mantém a reserva até conferir o extrato.
    await deps.store.settle(operationId, task.maxCostCents, estimateTokens(prompt), 0, true);
    throw new AiError(502, 'ai_provider_failed', 'O provedor de IA falhou. Tente novamente.');
  }
  const actualCents = Math.min(task.maxCostCents, Math.ceil(
    (result.inputTokens * price.inputCentsPer1k + result.outputTokens * price.outputCentsPer1k) / 1000));
  await deps.store.settle(operationId, actualCents, result.inputTokens, result.outputTokens, false);
  const response = { text: result.text, model: task.model, operation_id: operationId, cached: false };
  if (task.cacheable && controls.cacheTtlS > 0) {
    await deps.store.cacheSet(cacheKey, identity, task.model, task.contentVersion, response, controls.cacheTtlS);
  }
  // Alertas 50/80/100%: um por faixa e período, falha registrada p/ retry.
  if (deps.notifyAdmin) {
    const spent = await deps.store.spentTodayCents();
    const period = `day:${new Date(Date.now() - 4 * 3600_000).toISOString().slice(0, 10)}`;
    for (const threshold of alertThresholds(spent, controls.dailyBudgetCents)) {
      if (await deps.store.claimAlert(period, threshold, spent, controls.dailyBudgetCents)) {
        try {
          await deps.notifyAdmin(threshold, spent, controls.dailyBudgetCents);
          await deps.store.alertResult(period, threshold, true);
        } catch (e) {
          await deps.store.alertResult(period, threshold, false, e instanceof Error ? e.message : 'erro');
        }
      }
    }
  }
  return response;
}
