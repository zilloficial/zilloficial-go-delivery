import { describe, expect, it } from 'vitest';
import { occurrenceActions, occurrenceWhere, type Occurrence } from './occurrences';
import { notificationLink } from './notificationLink';

const base: Occurrence = {
  id: 'o1', delivery_id: 'd1', opened_by: 'm1', opened_by_role: 'courier',
  merchant_id: 'l1', courier_id: 'm1', target: 'merchant', reason: 'recipient_absent',
  description: null, status: 'open', created_at: new Date().toISOString(),
};

describe('ocorrências', () => {
  it('com o lojista: ele responde, escala ou resolve; motoboy só responde', () => {
    expect(occurrenceWhere(base)).toBe('Com o lojista');
    expect(occurrenceActions(base, 'merchant')).toEqual({ escalate: true, resolve: true, reply: true });
    expect(occurrenceActions(base, 'courier')).toEqual({ escalate: false, resolve: false, reply: true });
    expect(occurrenceActions(base, 'admin').resolve).toBe(false);
  });

  it('escalada: suporte resolve, lojista não escala de novo', () => {
    const esc = { ...base, target: 'support' as const, status: 'escalated' as const };
    expect(occurrenceWhere(esc)).toBe('Com o suporte GOLEVA');
    expect(occurrenceActions(esc, 'admin').resolve).toBe(true);
    expect(occurrenceActions(esc, 'merchant').escalate).toBe(false);
  });

  it('resolvida: ninguém responde nem resolve de novo', () => {
    const done = { ...base, status: 'resolved' as const };
    expect(occurrenceActions(done, 'merchant')).toEqual({ escalate: false, resolve: false, reply: false });
  });

  it('toque na notificação abre a ocorrência', () => {
    expect(notificationLink('occurrence', 'merchant', { occurrence_id: 'x' }))
      .toBe('/lojista/ocorrencias?ocorrencia=x');
    expect(notificationLink('occurrence', 'courier', { occurrence_id: 'x' }))
      .toBe('/entregador/ocorrencias?ocorrencia=x');
  });
});
