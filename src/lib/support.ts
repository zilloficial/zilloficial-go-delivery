/** Canal de suporte com chat ao vivo: tipos e textos compartilhados. */

export type SupportStatus = 'waiting' | 'active' | 'closed';
export type SupportSenderKind = 'user' | 'support' | 'system';

export interface SupportConversation {
  id: string;
  user_id: string;
  user_role: 'merchant' | 'courier';
  status: SupportStatus;
  assigned_to: string | null;
  assigned_name: string | null;
  user_name: string;
  store_name: string | null;
  last_body: string | null;
  last_message_at: string;
  created_at: string;
  closed_at: string | null;
  user_unread: number;
  support_unread: number;
}

export interface SupportMessage {
  id: string;
  sender_id: string | null;
  sender_kind: SupportSenderKind;
  sender_name: string | null;
  body: string;
  created_at: string;
}

export interface SupportHours {
  enabled: boolean;
  days: number[];
  start: string;
  end: string;
}

export const SUPPORT_STATUS_LABEL: Record<SupportStatus, string> = {
  waiting: 'Aguardando atendimento',
  active: 'Em atendimento',
  closed: 'Encerrada',
};

/** Quem está falando, do jeito que o plantão precisa ver. */
export function supportWho(c: Pick<SupportConversation, 'user_role' | 'user_name' | 'store_name'>): string {
  return c.user_role === 'merchant'
    ? `${c.store_name ?? c.user_name} · lojista (${c.user_name})`
    : `${c.user_name} · motoboy`;
}

export const SUPPORT_DAY_LABEL = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
