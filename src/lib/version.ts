/**
 * Versão do aplicativo e publicação controlada pelo painel.
 *
 * APP_VERSION vem do package.json no build (vite.config.ts injeta
 * __APP_VERSION__). A versão "publicada" mora no servidor
 * (GET /app-version): o dono prepara a próxima versão no painel
 * (Admin › Versão do app) e só libera aos usuários ao clicar em
 * "Publicar versão". Enquanto não publica, ninguém é avisado para
 * atualizar e funcionalidades atrás de isFeatureReleased ficam ocultas
 * para lojistas/motoboys (a equipe admin vê em preview).
 *
 * Para lançar uma versão nova: suba a versão no package.json, faça o
 * deploy, confira logado como admin e publique a mesma versão no painel.
 */

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '1.0.0';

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
 * Feature-flag por versão: true quando a versão publicada já alcançou
 * `minVersion`. Com `preview` (equipe admin conferindo antes de publicar),
 * sempre true. Uso: const { released } = useFeatureReleased('1.2.0');
 */
export function isFeatureReleased(
  minVersion: string,
  publishedVersion: string | null | undefined,
  preview = false,
): boolean {
  if (preview) return true;
  if (!publishedVersion) return false;
  return compareVersions(publishedVersion, minVersion) >= 0;
}
