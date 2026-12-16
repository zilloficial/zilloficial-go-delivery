import { describe, expect, it } from 'vitest';
import {
  APP_VERSION, BUILD_ID, compareVersions, hasUpdateAvailable, isFeatureReleased, isRealBuildId,
  isNewerVersion, isValidVersion, parseVersion, pendingUpdateCount, shouldNotifyUpdate, shouldShowUpdateBanner,
} from './version';

describe('versão do app', () => {
  it('APP_VERSION vem do package.json no formato x.y.z', () => {
    expect(isValidVersion(APP_VERSION)).toBe(true);
  });

  it('valida o formato x.y.z', () => {
    expect(isValidVersion('1.0.0')).toBe(true);
    expect(isValidVersion('10.20.30')).toBe(true);
    expect(isValidVersion('1.0')).toBe(false);
    expect(isValidVersion('v1.0.0')).toBe(false);
    expect(isValidVersion('1.0.0-beta')).toBe(false);
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('abc')).toBeNull();
  });

  it('compara numericamente', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.1.0', '1.0.9')).toBe(1);
    expect(compareVersions('1.0.0', '2.0.0')).toBe(-1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(isNewerVersion('1.1.0', '1.0.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false);
  });

  it('BUILD_ID existe; placeholder/dev não conta como build real', () => {
    expect(typeof BUILD_ID).toBe('string');
    expect(BUILD_ID.length).toBeGreaterThan(0);
    expect(isRealBuildId('df2112a790c0c6ea')).toBe(true);
    expect(isRealBuildId('dev')).toBe(false);
    expect(isRealBuildId('__GO_BUILD_ID__')).toBe(false);
    expect(isRealBuildId(null)).toBe(false);
  });

  it('detecção automática: build novo mostra botão sem subir número', () => {
    const published = { version: '1.1.1', build_id: 'build-a' };
    expect(hasUpdateAvailable(published, '1.1.0', 'build-a')).toBe(false);
    expect(hasUpdateAvailable(published, '1.1.0', 'build-b')).toBe(true);
    expect(hasUpdateAvailable({ version: '1.1.1', build_id: null }, '1.1.0', 'build-a')).toBe(true);
    expect(hasUpdateAvailable(published, '1.2.0', 'build-a')).toBe(true);
    expect(hasUpdateAvailable(null, '1.2.0', 'build-b')).toBe(false);
  });

  it('aviso ao usuário manda o build publicado', () => {
    expect(shouldNotifyUpdate({ version: '1.1.2', build_id: 'build-b' }, '1.1.0', 'build-a')).toBe(true);
    // já roda o build publicado: sem aviso, mesmo com número à frente
    expect(shouldNotifyUpdate({ version: '1.1.2', build_id: 'build-b' }, '1.1.0', 'build-b')).toBe(false);
    // servidor antigo sem build: comparação de versão
    expect(shouldNotifyUpdate({ version: '1.2.0', build_id: null }, '1.1.0', 'build-a')).toBe(true);
    expect(shouldNotifyUpdate({ version: '1.1.0', build_id: null }, '1.1.0', 'build-a')).toBe(false);
  });

  it('badge conta as publicações que faltam aplicar neste aparelho', () => {
    const published = { version: '1.3.5', build_id: 'build-e', seq: 5 };
    expect(pendingUpdateCount(published, 2, '1.3.0', 'build-b')).toBe(3);
    expect(pendingUpdateCount(published, 4, '1.3.0', 'build-b')).toBe(1);
    // sem registro local ou servidor antigo sem seq: conta 1
    expect(pendingUpdateCount(published, null, '1.3.0', 'build-b')).toBe(1);
    expect(pendingUpdateCount({ version: '1.3.5', build_id: 'build-e' }, 2, '1.3.0', 'build-b')).toBe(1);
    // já roda o build publicado: badge some
    expect(pendingUpdateCount(published, 2, '1.3.0', 'build-e')).toBe(0);
    expect(pendingUpdateCount(null, 2, '1.3.0', 'build-b')).toBe(0);
  });

  it('sem liberação do superadmin, usuário comum não vê botão de atualizar', () => {
    // build novo no servidor, ainda não publicado: quem roda o build
    // liberado não é avisado de nada
    const liberada = { version: '1.3.5', build_id: 'build-a', seq: 5 };
    expect(shouldShowUpdateBanner(liberada, { appliedSeq: 5, appVersion: '1.3.0', buildId: 'build-a' })).toBe(false);
    expect(pendingUpdateCount(liberada, 5, '1.3.0', 'build-a')).toBe(0);
    // quem já pegou build mais novo antes da liberação também não vê banner
    expect(shouldShowUpdateBanner(liberada, { appliedSeq: 5, appVersion: '1.3.0', buildId: 'build-b' })).toBe(false);
    // no Admin o banner nunca aparece (estado fica na tela Versão do app)
    expect(shouldShowUpdateBanner({ version: '1.3.6', build_id: 'build-b', seq: 6 },
      { isAdminRoute: true, appliedSeq: 5, appVersion: '1.3.0', buildId: 'build-a' })).toBe(false);
  });

  it('depois que o superadmin publica, usuário atrasado vê o botão', () => {
    const publicada = { version: '1.3.6', build_id: 'build-b', seq: 6 };
    expect(shouldShowUpdateBanner(publicada, { appliedSeq: 5, appVersion: '1.3.0', buildId: 'build-a' })).toBe(true);
    expect(pendingUpdateCount(publicada, 5, '1.3.0', 'build-a')).toBe(1);
    // já atualizou para a liberada: some
    expect(shouldShowUpdateBanner(publicada, { appliedSeq: 6, appVersion: '1.3.0', buildId: 'build-b' })).toBe(false);
  });

  it('feature-flag só libera depois de publicar', () => {
    expect(isFeatureReleased('1.2.0', '1.1.0')).toBe(false);
    expect(isFeatureReleased('1.2.0', '1.2.0')).toBe(true);
    expect(isFeatureReleased('1.2.0', '1.3.0')).toBe(true);
    expect(isFeatureReleased('1.2.0', null)).toBe(false);
  });
});
