import { describe, expect, it } from 'vitest';
import { isFinePointer, wheelAction } from './mapGestures';

describe('gestos do mapa no desktop', () => {
  it('rodinha pura rola a página, Ctrl/Cmd+rodinha dá zoom', () => {
    expect(wheelAction({ ctrlKey: false })).toBe('page');
    expect(wheelAction({ ctrlKey: true })).toBe('zoom');
    expect(wheelAction({ ctrlKey: false, metaKey: true })).toBe('zoom');
  });
  it('detecta mouse/trackpad sem quebrar sem matchMedia', () => {
    expect(isFinePointer(() => ({ matches: true }))).toBe(true);
    expect(isFinePointer(() => ({ matches: false }))).toBe(false);
    expect(isFinePointer(() => { throw new Error('x'); })).toBe(false);
  });
});
