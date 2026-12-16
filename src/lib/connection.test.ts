import { describe, expect, it } from 'vitest';
import { courierConnected } from './connection';

describe('indicador de conexão do motoboy', () => {
  it('SSE fora mas API respondendo pelo polling: conectado (não mente em vermelho)', () => {
    expect(courierConnected({ net: true, realtimeOk: false, apiOk: true })).toBe(true);
  });
  it('tempo real de pé: conectado mesmo sem leitura recente da API', () => {
    expect(courierConnected({ net: true, realtimeOk: true, apiOk: false })).toBe(true);
  });
  it('sem rede no aparelho: sem conexão de verdade', () => {
    expect(courierConnected({ net: false, realtimeOk: true, apiOk: true })).toBe(false);
  });
  it('SSE e API fora com rede: sem conexão', () => {
    expect(courierConnected({ net: true, realtimeOk: false, apiOk: false })).toBe(false);
  });
});
