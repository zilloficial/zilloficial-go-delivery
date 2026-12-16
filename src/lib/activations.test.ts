import { describe, expect, it } from 'vitest';
import { courierGpsGate, merchantPushBlocksCall, merchantPushGate, storeLocationOk } from './activations';

describe('lojista: notificações obrigatórias para chamar', () => {
  it('push ativo libera; sem ativar bloqueia o chamar', () => {
    expect(merchantPushGate({ serverPush: true, permission: 'granted', isOn: true, turnedOff: false })).toBe('ok');
    expect(merchantPushGate({ serverPush: true, permission: 'default', isOn: false, turnedOff: false })).toBe('activate');
    expect(merchantPushBlocksCall('activate')).toBe(true);
    expect(merchantPushBlocksCall('ok')).toBe(false);
  });

  it('negado e não suportado bloqueiam com instrução (não contorna)', () => {
    expect(merchantPushGate({ serverPush: true, permission: 'denied', isOn: false, turnedOff: false })).toBe('denied');
    expect(merchantPushGate({ serverPush: true, permission: 'unsupported', isOn: false, turnedOff: false })).toBe('unsupported');
    expect(merchantPushBlocksCall('denied')).toBe(true);
    expect(merchantPushBlocksCall('unsupported')).toBe(true);
  });

  it('desligou no Perfil volta a bloquear; servidor sem push não bloqueia', () => {
    expect(merchantPushGate({ serverPush: true, permission: 'granted', isOn: false, turnedOff: true })).toBe('activate');
    expect(merchantPushGate({ serverPush: false, permission: 'default', isOn: false, turnedOff: false })).toBe('unavailable');
    expect(merchantPushBlocksCall('unavailable')).toBe(false);
  });
});

describe('lojista: localização da loja confirmada', () => {
  it('pino em Sorriso/MT é válido', () => {
    expect(storeLocationOk({ lat: -12.545, lng: -55.721 })).toBe(true);
  });
  it('sem endereço, 0,0 ou fora do Brasil não chama', () => {
    expect(storeLocationOk(null)).toBe(false);
    expect(storeLocationOk(undefined)).toBe(false);
    expect(storeLocationOk({ lat: 0, lng: 0 })).toBe(false);
    expect(storeLocationOk({ lat: 40.7, lng: -74 })).toBe(false);
    expect(storeLocationOk({ lat: Number.NaN, lng: -55 })).toBe(false);
  });
});

describe('motoboy: GPS obrigatório para ficar online', () => {
  it('permissão + posição libera; sem permissão pede ativação', () => {
    expect(courierGpsGate({ permission: 'granted', hasPosition: true, inDelivery: false })).toBe('ok');
    expect(courierGpsGate({ permission: 'prompt', hasPosition: false, inDelivery: false })).toBe('activate');
    expect(courierGpsGate({ permission: 'unknown', hasPosition: false, inDelivery: false })).toBe('activate');
  });
  it('negado bloqueia o online; em entrega nunca derruba', () => {
    expect(courierGpsGate({ permission: 'denied', hasPosition: false, inDelivery: false })).toBe('denied');
    expect(courierGpsGate({ permission: 'denied', hasPosition: false, inDelivery: true })).toBe('ok');
    expect(courierGpsGate({ permission: 'unsupported', hasPosition: false, inDelivery: false })).toBe('unsupported');
  });
});
