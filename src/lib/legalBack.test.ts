import { describe, expect, it } from 'vitest';
import { legalBackFromState, legalBackTarget } from './legalBack';

describe('legalBackTarget', () => {
  it('veio da landing volta para a landing', () => {
    expect(legalBackTarget('/')).toBe('/');
  });

  it('veio de dentro do app volta para as boas-vindas', () => {
    for (const from of ['/boas-vindas', '/entrar', '/cadastro/lojista', '/cadastro/entregador', '/lojista', '/entregador/perfil']) {
      expect(legalBackTarget(from)).toBe('/boas-vindas');
    }
  });

  it('abriu direto ou origem desconhecida volta para as boas-vindas', () => {
    for (const from of [undefined, null, '', 42, {}, '/termos', '/privacidade']) {
      expect(legalBackTarget(from)).toBe('/boas-vindas');
    }
  });
});

describe('legalBackFromState', () => {
  it('lê a origem do state da navegação', () => {
    expect(legalBackFromState({ from: '/' })).toBe('/');
    expect(legalBackFromState({ from: '/entrar' })).toBe('/boas-vindas');
    expect(legalBackFromState(null)).toBe('/boas-vindas');
    expect(legalBackFromState(undefined)).toBe('/boas-vindas');
  });
});
