import { describe, expect, it } from 'vitest';
import { SUPPORT_STATUS_LABEL, supportWho } from './support';
import { notificationLink } from './notificationLink';

describe('suporte GOLEVA', () => {
  it('identifica quem está falando (loja ou motoboy)', () => {
    expect(supportWho({ user_role: 'merchant', user_name: 'Ana', store_name: 'Holy Burguer' }))
      .toBe('Holy Burguer · lojista (Ana)');
    expect(supportWho({ user_role: 'courier', user_name: 'João', store_name: null }))
      .toBe('João · motoboy');
  });

  it('status da fila em português', () => {
    expect(SUPPORT_STATUS_LABEL.waiting).toBe('Aguardando atendimento');
    expect(SUPPORT_STATUS_LABEL.active).toBe('Em atendimento');
    expect(SUPPORT_STATUS_LABEL.closed).toBe('Encerrada');
  });

  it('notificação de suporte abre o chat do papel certo', () => {
    expect(notificationLink('support_message', 'courier', {})).toBe('/entregador/suporte');
    expect(notificationLink('support_message', 'merchant', {})).toBe('/lojista/suporte');
    expect(notificationLink('support_message', 'admin', {})).toBe('/admin/suporte');
  });
});
