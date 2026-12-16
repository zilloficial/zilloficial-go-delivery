/** Destino ao tocar numa notificação: abre direto no ponto mencionado.
 *  Espelhado no servidor em pushUrl (server/src/push.ts) para o push. */
export function notificationLink(
  type: string,
  role: string | null | undefined,
  data: Record<string, unknown> | null | undefined,
): string | null {
  const deliveryId = typeof data?.delivery_id === 'string' ? data.delivery_id : null;
  if (type === 'occurrence') {
    const oid = typeof data?.occurrence_id === 'string' ? data.occurrence_id : null;
    const base = role === 'courier' ? '/entregador/ocorrencias'
      : role === 'merchant' ? '/lojista/ocorrencias' : '/admin/ocorrencias';
    return oid ? `${base}?ocorrencia=${oid}` : base;
  }
  if (type === 'new_offer') return '/entregador/entregas?aba=pendentes';
  if (type.startsWith('delivery_')) {
    if (!deliveryId) return role === 'courier' ? '/entregador/entregas' : '/lojista/entregas';
    return role === 'courier' ? `/entregador/entrega/${deliveryId}` : `/lojista/entregas/${deliveryId}`;
  }
  // Mensalidade/assinatura (vencida, vencendo, cobrança, nível Grátis/Pro):
  // direto na tela de regularizar.
  if (type.startsWith('subscription_')) return '/entregador/assinatura';
  if (type === 'payout_done' || type === 'payout_closed' || type === 'challenge_completed') {
    return '/entregador/ganhos';
  }
  if (type === 'support_message') {
    if (role === 'courier') return '/entregador/suporte';
    if (role === 'merchant') return '/lojista/suporte';
    return '/admin/suporte';
  }
  if (type === 'pix_change_request') return '/admin/pix';
  if (type === 'pix_change_decision') return '/entregador/perfil';
  if (type === 'recharge_confirmed') return '/lojista/financeiro';
  if (type === 'account_update') return role === 'courier' ? '/entregador/perfil' : '/lojista/perfil';
  if (type === 'broadcast') {
    // Aviso com destino (ex.: ativar Pix -> Ganhos > Pix) abre a tela certa;
    // sem destino, ler na central já é o destino.
    const link = typeof data?.link === 'string' ? data.link : null;
    return link && /^\/(entregador|lojista)(\/|\?|$)/.test(link) ? link : null;
  }
  return role === 'courier' ? '/entregador' : role === 'merchant' ? '/lojista' : null;
}
