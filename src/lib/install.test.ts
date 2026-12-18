import { describe, expect, it } from 'vitest';
import { installPlatform, isSignupPath, shouldOfferInstall } from './install';

describe('installPlatform', () => {
  it('detecta iPhone e Android', () => {
    expect(installPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('ios');
    expect(installPlatform('Mozilla/5.0 (Linux; Android 14; SM-S918B)')).toBe('android');
    expect(installPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('outro');
  });
});

describe('isSignupPath', () => {
  it('só cadastro de lojista/entregador dispara o aviso', () => {
    expect(isSignupPath('/cadastro/lojista')).toBe(true);
    expect(isSignupPath('/cadastro/entregador')).toBe(true);
    expect(isSignupPath('/cadastro/concluido')).toBe(false);
    expect(isSignupPath('/entrar')).toBe(false);
    expect(isSignupPath('/')).toBe(false);
  });
});

describe('shouldOfferInstall', () => {
  it('não oferece se já instalado nem se recusou nesta sessão', () => {
    expect(shouldOfferInstall({ standalone: false, refusedThisSession: false })).toBe(true);
    expect(shouldOfferInstall({ standalone: true, refusedThisSession: false })).toBe(false);
    expect(shouldOfferInstall({ standalone: false, refusedThisSession: true })).toBe(false);
  });
});
