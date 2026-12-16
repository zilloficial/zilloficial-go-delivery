/**
 * Versão do aplicativo e publicação controlada pelo painel.
 *
 * APP_VERSION vem do package.json no build (vite.config.ts injeta
 * __APP_VERSION__). A versão "publicada" mora no servidor
 * (GET /app-version): o dono prepara a próxima versão no painel
 * (Admin › Versão do app) e só libera aos usuários ao clicar em
 * "Publicar versão". Enquanto não publica, ninguém é avisado para
 * atualizar e funcionalidades atrás de isFeatureReleased ficam ocultas
 * até a versão ser publicada pelo botão Atualizar.
 */

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '1.0.0';

/**
 * Identificador deste build: hash do conteúdo gerado (vite.config.ts).
 * Muda sozinho a cada deploy com código novo, sem ninguém subir número
 * de versão; rebuild sem mudança mantém o mesmo id. Em dev/teste, 'dev'.
 */
// Sem comparação aqui: o minificador dobraria a condição antes de o
// plugin trocar o placeholder pelo hash. Quem valida é isRealBuildId.
export const BUILD_ID: string =
  typeof __BUILD_ID__ !== 'undefined' && __BUILD_ID__ ? __BUILD_ID__ : 'dev';

/** Build de verdade (hash injetado), não dev nem placeholder sem troca. */
export const isRealBuildId = (id: string | null | undefined): boolean =>
  !!id && id !== 'dev' && id !== '__GO_' + 'BUILD_ID__';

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
 * `minVersion`. Uso: const mostrarNovo = useFeatureReleased('1.4.0');
 */
export function isFeatureReleased(
  minVersion: string,
  publishedVersion: string | null | undefined,
): boolean {
  if (!publishedVersion) return false;
  return compareVersions(publishedVersion, minVersion) >= 0;
}

/**
 * Há atualização para o dono publicar? Versão deste painel maior que a
 * publicada OU build diferente do build publicado (deploy novo sem
 * mexer no número). O backend confirma no clique (409 se não houver).
 */
export function hasUpdateAvailable(
  published: { version: string; build_id?: string | null } | null | undefined,
  appVersion: string = APP_VERSION,
  buildId: string = BUILD_ID,
): boolean {
  if (!published) return false;
  if (isNewerVersion(appVersion, published.version)) return true;
  return isRealBuildId(buildId) && buildId !== (published.build_id ?? null);
}

/**
 * Usuário deve ver "Nova versão disponível"? Com build publicado, manda
 * o build: quem já roda o build publicado não é avisado, mesmo se o
 * número publicado ficou à frente do package.json. Sem build publicado
 * (servidor antigo), cai na comparação de versão.
 */
export function shouldNotifyUpdate(
  published: { version: string; build_id?: string | null } | null | undefined,
  appVersion: string = APP_VERSION,
  buildId: string = BUILD_ID,
): boolean {
  if (!published) return false;
  if (published.build_id) return published.build_id !== buildId;
  return isNewerVersion(published.version, appVersion);
}

/**
 * Quantas atualizações faltam aplicar neste aparelho (número do badge).
 * Cada publicação do dono sobe `seq` no servidor; o aparelho guarda a
 * última sequência aplicada. Sem sequência (servidor antigo) ou sem
 * registro local, há atualização = 1.
 */
/**
 * Banner "Nova versão disponível" para o usuário comum: só depois que o
 * superadmin publica em Admin › Versão do app. Build novo no servidor,
 * sozinho, não avisa ninguém: quem roda o build liberado não vê nada, e
 * quem já aplicou a sequência liberada (ou já pegou build mais novo antes
 * da liberação) também não. No Admin nunca aparece — lá quem manda é a
 * tela Versão do app, só do superadmin.
 */
export function shouldShowUpdateBanner(
  published: { version: string; build_id?: string | null; seq?: number | null } | null | undefined,
  opts: { isAdminRoute?: boolean; appliedSeq?: number | null; appVersion?: string; buildId?: string } = {},
): boolean {
  if (opts.isAdminRoute) return false;
  if (published?.seq != null && opts.appliedSeq != null && opts.appliedSeq >= published.seq) return false;
  return shouldNotifyUpdate(published, opts.appVersion, opts.buildId);
}

export function pendingUpdateCount(
  published: { version: string; build_id?: string | null; seq?: number | null } | null | undefined,
  appliedSeq: number | null | undefined,
  appVersion: string = APP_VERSION,
  buildId: string = BUILD_ID,
): number {
  if (published?.seq != null && appliedSeq != null && appliedSeq >= published.seq) return 0;
  if (!shouldNotifyUpdate(published, appVersion, buildId)) return 0;
  if (published?.seq != null && appliedSeq != null)
    return Math.max(1, published.seq - appliedSeq);
  return 1;
}
