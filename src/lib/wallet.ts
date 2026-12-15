/**
 * Extrato da carteira do lojista: classificação das movimentações de
 * GET /merchant/credits (recargas, débitos de corrida, estornos e ajustes).
 * O `kind` vem da API; a descrição é só reforço quando o kind é genérico.
 */

export type WalletEntryKind = 'recharge' | 'delivery' | 'refund' | 'other';

export const CREDIT_TX_LABEL: Record<string, string> = {
  recharge: 'Recarga de créditos',
  recharge_credit: 'Recarga de créditos',
  credit_recharge: 'Recarga de créditos',
  topup: 'Recarga de créditos',
  admin_credit: 'Crédito adicionado',
  admin_debit: 'Crédito removido',
  delivery_debit: 'Corrida paga com créditos',
  delivery_reserve: 'Saldo reservado para corrida',
  delivery_release: 'Reserva de corrida liberada',
  delivery_refund: 'Estorno de corrida (créditos devolvidos)',
  recharge_refund: 'Estorno de recarga',
  recharge_chargeback: 'Estorno de recarga (chargeback)',
  refund: 'Estorno',
  chargeback: 'Estorno',
};

export function classifyCreditTx(kind: string, description?: string | null): WalletEntryKind {
  const k = (kind ?? '').toLowerCase();
  const d = (description ?? '').toLowerCase();
  if (/refund|estorno|chargeback|devol/.test(k) || /estorno|devolvid/.test(d)) return 'refund';
  if (/recharge|topup|top_up|recarga/.test(k) || /recarga/.test(d)) return 'recharge';
  if (/delivery|corrida|entrega/.test(k) || /corrida|entrega/.test(d)) return 'delivery';
  return 'other';
}

export const WALLET_FILTERS: { value: WalletEntryKind | 'all'; label: string }[] = [
  { value: 'all', label: 'Tudo' },
  { value: 'recharge', label: 'Recargas' },
  { value: 'delivery', label: 'Corridas' },
  { value: 'refund', label: 'Estornos' },
  { value: 'other', label: 'Ajustes' },
];
