/**
 * Teto de saldo negativo do lojista (regra final do Zill, 2026-12-17):
 * o negativo máximo é R$ 8,00 (uma entrega). Se um débito levaria o
 * disponível para além de -R$ 8,00, ele NÃO é feito — nada de débito
 * parcial até o piso nem diferença absorvida pela GOLEVA. A aprovação da
 * justificativa fica pendente até o lojista recarregar o suficiente
 * para o débito inteiro caber (resultado >= -R$ 8,00).
 *
 * A autoridade é o SQL (migration 20261230_teto_negativo.sql:
 * decide_route_justification). Este módulo espelha a conta em
 * TypeScript para teste e para os caminhos TS que debitam a carteira
 * (ajuste manual do Admin) e creditam recarga.
 */

/** Piso do saldo disponível de créditos do lojista (-R$ 8,00). */
export const MERCHANT_NEGATIVE_FLOOR_CENTS = -800;

export interface MerchantDebitEvaluation {
  /** true só se o débito inteiro cabe sem passar do piso. */
  allowed: boolean;
  /** Saldo total depois do débito (se fosse feito). */
  balanceAfterCents: number;
  /** Disponível (saldo - reservado) depois do débito. */
  availableAfterCents: number;
  /**
   * Quanto o lojista precisa recarregar (em créditos) para o débito
   * caber no teto; 0 quando já cabe.
   */
  missingCents: number;
}

/**
 * Avalia um débito que pode negativar (re-débito de justificativa
 * aprovada). O piso vale sobre o DISPONÍVEL (saldo - reservado):
 * o reservado de outras entregas já está comprometido e a liquidação
 * dele não muda o disponível, então o saldo total também nunca cai
 * abaixo de -R$ 8,00 por esse caminho. Enquanto estiver negativo,
 * outro débito só entra se o resultado continuar >= -R$ 8,00.
 */
export function evaluateMerchantDebit(args: {
  balanceCents: number;
  reservedCents: number;
  amountCents: number;
}): MerchantDebitEvaluation {
  const amount = Math.max(0, args.amountCents);
  const balanceAfterCents = args.balanceCents - amount;
  const availableAfterCents = balanceAfterCents - args.reservedCents;
  const missingCents = Math.max(0, MERCHANT_NEGATIVE_FLOOR_CENTS - availableAfterCents);
  return {
    allowed: missingCents === 0,
    balanceAfterCents,
    availableAfterCents,
    missingCents,
  };
}

export interface RechargeOffset {
  /** Parte dos créditos que abateu o saldo negativo, na hora. */
  offsetCents: number;
  /** Saldo total depois da recarga. */
  balanceAfterCents: number;
  /** Disponível depois da recarga. */
  availableAfterCents: number;
}

/**
 * Recarga com saldo negativo: os créditos abatem o negativo
 * automaticamente antes de virar saldo positivo. Exemplo do Zill:
 * saldo -R$ 8,00, recarga de R$ 50,00 entra R$ 45,00 em créditos,
 * abate os R$ 8,00 e o saldo final é R$ 37,00.
 */
export function rechargeOffset(args: {
  balanceCents: number;
  reservedCents: number;
  creditsCents: number;
}): RechargeOffset {
  const credits = Math.max(0, args.creditsCents);
  const availableBefore = args.balanceCents - args.reservedCents;
  const offsetCents = Math.min(credits, Math.max(0, -availableBefore));
  const balanceAfterCents = args.balanceCents + credits;
  return {
    offsetCents,
    balanceAfterCents,
    availableAfterCents: balanceAfterCents - args.reservedCents,
  };
}
