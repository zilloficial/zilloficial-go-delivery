import { describe, expect, it } from 'vitest';
import { dispatchRadiusMeters } from './dispatch';

describe('raio progressivo de distribuição', () => {
  it('segue 3 → 6 → 10 km rápido (oferta em 5–10 s)', () => {
    expect(dispatchRadiusMeters(0)).toBe(3000);
    expect(dispatchRadiusMeters(4.9)).toBe(3000);
    expect(dispatchRadiusMeters(5)).toBe(6000);
    expect(dispatchRadiusMeters(9.9)).toBe(6000);
    expect(dispatchRadiusMeters(10)).toBe(10000);
    expect(dispatchRadiusMeters(500)).toBe(10000);
  });
});
