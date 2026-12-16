// Ocorrências: motoboy -> lojista da corrida; lojista resolve ou
// escala para o super admin/suporte; lojista também abre direto para
// o suporte. Regras puras aqui, rotas em routes/occurrences.ts.

export const OCCURRENCE_REASONS = [
  'recipient_absent', 'wrong_address', 'recipient_refused',
  'product_problem', 'vehicle_problem', 'location_failure',
  'return_contested', 'other',
] as const;
export type OccurrenceReason = (typeof OCCURRENCE_REASONS)[number];

export const REASON_LABEL: Record<OccurrenceReason, string> = {
  recipient_absent: 'Cliente não atendeu',
  wrong_address: 'Endereço errado',
  recipient_refused: 'Cliente recusou a entrega',
  product_problem: 'Produto com problema',
  vehicle_problem: 'Problema com a moto',
  location_failure: 'Falha de GPS / localização',
  return_contested: 'Contestação de devolução',
  other: 'Outra ocorrência',
};

/** Motivos que, depois da coleta, fazem a corrida voltar para a loja. */
export const RETURN_REASONS: OccurrenceReason[] = [
  'recipient_absent', 'wrong_address', 'recipient_refused', 'product_problem',
];

export interface OccurrenceRow {
  id: string;
  delivery_id: string | null;
  opened_by: string;
  opened_by_role: string;
  merchant_id: string | null;
  courier_id: string | null;
  target: 'merchant' | 'support';
  status: 'open' | 'escalated' | 'resolved' | 'closed';
  [k: string]: unknown;
}

/** Quem pode ver: participantes da corrida/ocorrência ou Admin.
 *  Ninguém vê ocorrência de corrida que não é dele. */
export function canSeeOccurrence(
  o: OccurrenceRow, userId: string, role: string,
): boolean {
  if (role === 'admin' || role === 'superadmin') return true;
  return o.opened_by === userId || o.merchant_id === userId || o.courier_id === userId;
}

/** Quem resolve: lojista enquanto está com ele; suporte/Admin quando
 *  escalada ou aberta direto para o suporte. */
export function canResolveOccurrence(
  o: OccurrenceRow, userId: string, role: string,
): boolean {
  if (o.status === 'resolved' || o.status === 'closed') return false;
  if (role === 'admin' || role === 'superadmin') return o.target === 'support';
  return role === 'merchant' && o.target === 'merchant' && o.merchant_id === userId;
}

/** Escalar: só o lojista da ocorrência, e só enquanto está com ele. */
export function canEscalateOccurrence(
  o: OccurrenceRow, userId: string, role: string,
): boolean {
  return role === 'merchant' && o.target === 'merchant'
    && o.merchant_id === userId && o.status === 'open';
}
