/** Versões do aplicativo no formato simples x.y.z (semver sem sufixos). */
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Versão do servidor implantado (server/package.json). */
export const APP_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    return isValidVersion(pkg.version) ? pkg.version : '1.0.0';
  } catch { return '1.0.0'; }
})();

const VERSION_RE = /^\d+\.\d+\.\d+$/;

export function isValidVersion(v: unknown): v is string {
  return typeof v === 'string' && VERSION_RE.test(v.trim());
}

export function parseVersion(v: string): [number, number, number] | null {
  if (!isValidVersion(v)) return null;
  const [a, b, c] = v.trim().split('.').map(Number);
  return [a, b, c];
}

/** -1 se a < b, 0 se iguais, 1 se a > b. Versão inválida conta como 0.0.0. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a) ?? [0, 0, 0];
  const pb = parseVersion(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

export const isNewerVersion = (candidate: string, current: string): boolean =>
  compareVersions(candidate, current) > 0;

/**
 * Próxima versão automática do botão "Atualizar": pega a maior entre as
 * candidatas (publicada, em preparação, app implantado) e sobe o patch.
 * Ex.: maior 1.1.0 -> 1.1.1. Candidatas inválidas/nulas são ignoradas.
 */
export function nextPatchVersion(...candidates: Array<string | null | undefined>): string {
  let best: [number, number, number] = [1, 0, 0];
  for (const c of candidates) {
    const p = c ? parseVersion(c) : null;
    if (p && compareVersions(c!, `${best[0]}.${best[1]}.${best[2]}`) > 0) best = p;
  }
  return `${best[0]}.${best[1]}.${best[2] + 1}`;
}
