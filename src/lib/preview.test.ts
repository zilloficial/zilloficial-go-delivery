import { describe, expect, it } from 'vitest';
import { isPreviewFor, parsePreview } from './preview';

describe('modo prévia do Super Admin', () => {
  it('lê o registro válido e ignora lixo', () => {
    expect(parsePreview('{"userId":"u1","buildId":"abc"}')).toEqual({ userId: 'u1', buildId: 'abc' });
    expect(parsePreview(null)).toBeNull();
    expect(parsePreview('')).toBeNull();
    expect(parsePreview('não-json')).toBeNull();
    expect(parsePreview('{"userId":"u1"}')).toBeNull();
    expect(parsePreview('{"userId":"","buildId":"abc"}')).toBeNull();
  });

  it('vale só para a mesma conta e o mesmo build', () => {
    const state = { userId: 'super', buildId: 'build-2' };
    expect(isPreviewFor(state, 'super', 'build-2')).toBe(true);
    // Outro usuário no mesmo aparelho não herda a prévia.
    expect(isPreviewFor(state, 'lojista', 'build-2')).toBe(false);
    expect(isPreviewFor(state, null, 'build-2')).toBe(false);
    // Deploy novo depois de publicar não reativa sozinho.
    expect(isPreviewFor(state, 'super', 'build-3')).toBe(false);
    expect(isPreviewFor(null, 'super', 'build-2')).toBe(false);
  });
});
