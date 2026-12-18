// Ocorrências: motoboy -> lojista -> suporte. Rótulos e ações por papel.
export interface Occurrence {
  id: string;
  delivery_id: string | null;
  delivery_code?: string | null;
  delivery_status?: string | null;
  opened_by: string;
  opened_by_role: 'courier' | 'merchant';
  merchant_id: string | null;
  courier_id: string | null;
  merchant_name?: string | null;
  courier_name?: string | null;
  target: 'merchant' | 'support';
  reason: string;
  description: string | null;
  status: 'open' | 'escalated' | 'resolved' | 'closed';
  messages_count?: number;
  created_at: string;
}

export const REASON_LABEL: Record<string, string> = {
  recipient_absent: 'Cliente não atendeu',
  wrong_address: 'Endereço errado',
  recipient_refused: 'Cliente recusou a entrega',
  product_problem: 'Produto com problema',
  vehicle_problem: 'Problema com a moto',
  location_failure: 'Falha de GPS / localização',
  return_contested: 'Contestação de devolução',
  other: 'Outra ocorrência',
};

export const STATUS_LABEL: Record<Occurrence['status'], string> = {
  open: 'Aberta',
  escalated: 'Escalada ao suporte',
  resolved: 'Resolvida',
  closed: 'Encerrada',
};

export function occurrenceWhere(o: Occurrence): string {
  if (o.status === 'resolved' || o.status === 'closed') return 'Encerrada';
  return o.target === 'merchant' ? 'Com o lojista' : 'Com o suporte GOLEVA';
}

/** Ações que a tela mostra para cada papel (servidor confere de novo). */
export function occurrenceActions(
  o: Occurrence, role: 'courier' | 'merchant' | 'admin',
): { escalate: boolean; resolve: boolean; reply: boolean } {
  const open = o.status === 'open' || o.status === 'escalated';
  return {
    escalate: role === 'merchant' && o.target === 'merchant' && o.status === 'open',
    resolve: open && ((role === 'merchant' && o.target === 'merchant')
      || (role === 'admin' && o.target === 'support')),
    reply: open,
  };
}
