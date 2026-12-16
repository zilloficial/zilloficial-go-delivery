import { describe, expect, it } from 'vitest';
import { brl, isValidCNPJ, isValidCPF, isValidPlate, km, maskCPF, maskPhone, passwordIssues } from './format';

describe('formatação e validação', () => {
  it('valida CPF', () => {
    expect(isValidCPF('529.982.247-25')).toBe(true);
    expect(isValidCPF('111.111.111-11')).toBe(false);
    expect(isValidCPF('529.982.247-24')).toBe(false);
  });
  it('valida CNPJ', () => {
    expect(isValidCNPJ('11.222.333/0001-81')).toBe(true);
    expect(isValidCNPJ('11.222.333/0001-80')).toBe(false);
  });
  it('aplica máscaras', () => {
    expect(maskCPF('52998224725')).toBe('529.982.247-25');
    expect(maskPhone('65999990001')).toBe('(65) 99999-0001');
  });
  it('valida placa Mercosul e antiga', () => {
    expect(isValidPlate('ABC1D23')).toBe(true);
    expect(isValidPlate('abc-1234')).toBe(true);
    expect(isValidPlate('AB12345')).toBe(false);
  });
  it('formata moeda e distância', () => {
    expect(brl(1700).replace(/\s/g, ' ')).toBe('R$ 17,00');
    expect(km(800)).toBe('800 m');
    expect(km(4200)).toBe('4,2 km');
  });
  it('exige senha forte', () => {
    expect(passwordIssues('abc')).not.toBeNull();
    expect(passwordIssues('abcdefgh')).not.toBeNull();
    expect(passwordIssues('abcd1234')).not.toBeNull(); // curta + sequência
    expect(passwordIssues('Cavalo9Azul')).toBeNull();
  });
});
