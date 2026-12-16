import { describe, expect, it } from 'vitest';
import { isChunkLoadError, shouldAutoReload, RELOAD_COOLDOWN_MS } from './recovery';

describe('recuperação de tela branca', () => {
  it('reconhece erro de chunk antigo após deploy', () => {
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module: https://x/assets/Admin-abc.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed'))).toBe(true);
    expect(isChunkLoadError(new Error('Rendered more hooks than during the previous render'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(new Error('Failed to load module script: MIME type text/html'))).toBe(true);
  });
  it('recarrega uma vez e não entra em loop', () => {
    const now = 1_000_000;
    expect(shouldAutoReload(null, now)).toBe(true);
    expect(shouldAutoReload(now - 1000, now)).toBe(false);
    expect(shouldAutoReload(now - RELOAD_COOLDOWN_MS - 1, now)).toBe(true);
  });
});
