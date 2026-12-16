import { describe, expect, it } from 'vitest';
import { notificationLink } from './notificationLink';

describe('notificationLink', () => {
  it('mensalidade vencida abre a tela de regularizar', () => {
    expect(notificationLink('subscription_expired', 'courier', {})).toBe('/entregador/assinatura');
    expect(notificationLink('subscription_due_today', 'courier', {})).toBe('/entregador/assinatura');
    expect(notificationLink('subscription_admin_access_level', 'courier', {})).toBe('/entregador/assinatura');
  });
  it('entrega abre a entrega certa por papel', () => {
    expect(notificationLink('delivery_completed', 'courier', { delivery_id: 'abc' })).toBe('/entregador/entrega/abc');
    expect(notificationLink('delivery_completed', 'merchant', { delivery_id: 'abc' })).toBe('/lojista/entregas/abc');
    expect(notificationLink('new_offer', 'courier', { delivery_id: 'abc' })).toBe('/entregador/entregas?aba=pendentes');
  });
  it('financeiro por papel', () => {
    expect(notificationLink('payout_done', 'courier', {})).toBe('/entregador/ganhos');
    expect(notificationLink('payout_closed', 'courier', {})).toBe('/entregador/ganhos');
    expect(notificationLink('challenge_completed', 'courier', {})).toBe('/entregador/ganhos');
    expect(notificationLink('recharge_confirmed', 'merchant', {})).toBe('/lojista/financeiro');
  });
  it('conta e aviso', () => {
    expect(notificationLink('account_update', 'courier', {})).toBe('/entregador/perfil');
    expect(notificationLink('broadcast', 'merchant', {})).toBeNull();
  });
  it('aviso com destino abre a tela certa; destino externo é ignorado', () => {
    expect(notificationLink('broadcast', 'courier', { link: '/entregador/ganhos?pix=1' }))
      .toBe('/entregador/ganhos?pix=1');
    expect(notificationLink('broadcast', 'courier', { link: 'https://exemplo.com' })).toBeNull();
    expect(notificationLink('broadcast', 'courier', { link: '/admin/avisos' })).toBeNull();
  });
});
