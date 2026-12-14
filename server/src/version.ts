/** Versões do aplicativo no formato simples x.y.z (semver sem sufixos). */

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
