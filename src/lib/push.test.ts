import { beforeEach, describe, expect, it } from 'vitest';
import { markPushAsked, pushAlreadyAsked } from './push';

describe('permissão de push pedida uma vez', () => {
  beforeEach(() => localStorage.clear());
  it('antes de pedir, não está marcado', () => {
    expect(pushAlreadyAsked()).toBe(false);
  });
  it('depois de pedir (aceitou ou recusou), fica marcado para sempre', () => {
    markPushAsked();
    expect(pushAlreadyAsked()).toBe(true);
  });
});
