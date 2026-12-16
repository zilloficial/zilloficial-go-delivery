import { describe, expect, it } from 'vitest';
import { groupTemplates, templateFitsAudience, type BroadcastTemplate } from './broadcastTemplates';

const pix: BroadcastTemplate = {
  id: 'motoboy-pix-repasse', label: 'Ativar Pix para repasse', audience: 'couriers',
  title: 'Ative seu Pix para repasse', body: 'Ganhos > Pix', link: '/entregador/ganhos?pix=1',
};
const saldo: BroadcastTemplate = {
  id: 'lojista-saldo', label: 'Saldo acabando', audience: 'merchants',
  title: 'Saldo acabando', body: 'Recarregue', link: '/lojista/financeiro',
};

describe('modelos de aviso: trava de público', () => {
  it('modelo de Pix/repasse só vai para motoboy, nunca lojista nem todos', () => {
    expect(templateFitsAudience(pix, 'couriers')).toBe(true);
    expect(templateFitsAudience(pix, 'merchants')).toBe(false);
    expect(templateFitsAudience(pix, 'all')).toBe(false);
  });
  it('modelo de lojista só vai para lojista', () => {
    expect(templateFitsAudience(saldo, 'merchants')).toBe(true);
    expect(templateFitsAudience(saldo, 'couriers')).toBe(false);
  });
  it('agrupa por público', () => {
    const g = groupTemplates([pix, saldo]);
    expect(g.couriers).toEqual([pix]);
    expect(g.merchants).toEqual([saldo]);
    expect(g.all).toEqual([]);
  });
});
