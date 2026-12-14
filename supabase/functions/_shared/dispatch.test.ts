import { describe, expect, it } from 'vitest';
import { dispatchRadiusMeters } from './dispatch';

describe('raio progressivo de distribuição', () => {
  it('segue 2 → 4 → 6 → 10 km', () => {
    expect(dispatchRadiusMeters(0)).toBe(2000);
    expect(dispatchRadiusMeters(14.9)).toBe(2000);
    expect(dispatchRadiusMeters(15)).toBe(4000);
    expect(dispatchRadiusMeters(30)).toBe(6000);
    expect(dispatchRadiusMeters(59)).toBe(6000);
    expect(dispatchRadiusMeters(60)).toBe(10000);
    expect(dispatchRadiusMeters(500)).toBe(10000);
  });
});
