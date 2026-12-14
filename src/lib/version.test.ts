import { describe, expect, it } from 'vitest';
import {
  APP_VERSION, compareVersions, isFeatureReleased, isNewerVersion, isValidVersion, parseVersion,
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

  it('feature-flag só libera depois de publicar (admin vê em preview)', () => {
    expect(isFeatureReleased('1.2.0', '1.1.0')).toBe(false);
    expect(isFeatureReleased('1.2.0', '1.2.0')).toBe(true);
    expect(isFeatureReleased('1.2.0', '1.3.0')).toBe(true);
    expect(isFeatureReleased('1.2.0', null)).toBe(false);
    expect(isFeatureReleased('1.2.0', '1.1.0', true)).toBe(true);
  });
});
