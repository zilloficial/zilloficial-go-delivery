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
 * Maior versão válida entre as candidatas (preparação, app implantado),
 * ou null se nenhuma for válida. É a versão que o botão "Atualizar"
 * publica — exatamente a implantada, sem inflar o número.
 */
export function highestVersion(...candidates: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  for (const c of candidates) {
    if (c && isValidVersion(c) && (best === null || compareVersions(c, best) > 0)) best = c.trim();
  }
  return best;
}

/** Patch+1 (1.1.1 -> 1.1.2). Versão inválida conta como 0.0.0. */
export function bumpPatch(v: string): string {
  const [a, b, c] = parseVersion(v) ?? [0, 0, 0];
  return `${a}.${b}.${c + 1}`;
}

/**
 * Há atualização para publicar? Sim quando a versão implantada é maior
 * que a publicada OU quando o build do painel é diferente do build
 * publicado (deploy novo sem mexer no número da versão). Build ausente
 * (front antigo) só conta a versão.
 */
export function hasUpdateAvailable(input: {
  publishedVersion: string;
  publishedBuildId: string | null | undefined;
  candidateVersion: string | null | undefined;
  buildId: string | null | undefined;
}): boolean {
  if (input.candidateVersion && compareVersions(input.candidateVersion, input.publishedVersion) > 0) return true;
  const build = input.buildId?.trim();
  return !!build && build !== (input.publishedBuildId ?? null);
}

/**
 * Número que o clique publica: a versão implantada, se ela já é maior
 * que a publicada; senão patch+1 da publicada (build novo, mesmo número
 * no código — o número sobe sozinho).
 */
export function nextPublishedVersion(
  publishedVersion: string,
  candidateVersion: string | null | undefined,
): string {
  if (candidateVersion && compareVersions(candidateVersion, publishedVersion) > 0) {
    return candidateVersion.trim();
  }
  return bumpPatch(publishedVersion);
}
