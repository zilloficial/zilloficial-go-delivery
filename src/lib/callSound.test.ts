import { describe, expect, it } from 'vitest';
import { DEFAULT_CALL_SOUND_URL, MAX_RING_REPEATS, shouldRing } from './callSound';

const base = { online: true, hasActiveDelivery: false, offerCount: 0, pendingCount: 0, blocked: false };

describe('toque exclusivo de chamada', () => {
  it('toca com oferta ou corrida pendente, motoboy online e livre', () => {
    expect(shouldRing({ ...base, offerCount: 1 })).toBe(true);
    expect(shouldRing({ ...base, pendingCount: 2 })).toBe(true);
  });
  it('não toca sem chamada (avisos/repasse/mensalidade não entram aqui)', () => {
    expect(shouldRing(base)).toBe(false);
  });
  it('não toca offline, bloqueado ou em entrega', () => {
    expect(shouldRing({ ...base, online: false, offerCount: 1 })).toBe(false);
    expect(shouldRing({ ...base, blocked: true, offerCount: 1 })).toBe(false);
    expect(shouldRing({ ...base, hasActiveDelivery: true, pendingCount: 1 })).toBe(false);
  });
  it('para ao aceitar: sem oferta/pendente, não toca mais', () => {
    expect(shouldRing({ ...base, offerCount: 0, pendingCount: 0, hasActiveDelivery: true })).toBe(false);
  });
  it('som padrão embutido e teto de repetições', () => {
    expect(DEFAULT_CALL_SOUND_URL.startsWith('data:audio/mpeg;base64,')).toBe(true);
    expect(MAX_RING_REPEATS).toBeGreaterThan(0);
    expect(MAX_RING_REPEATS).toBeLessThanOrEqual(10);
  });
});
