import { describe, expect, it } from 'vitest';
import {
  CALL_REALERT_MS, CALL_SCREEN_MS, callPhase, callRealertSecondsLeft,
  callScreenSecondsLeft, eligiblePending, pendingBadgeLabel,
} from './callAlert';

const t0 = 1_700_000_000_000;

describe('chamada imediata: ciclo tela → badge → re-alerta em 10 s', () => {
  it('aparece no primeiro toque e fica o tempo normal de tela (20 s)', () => {
    expect(callPhase(t0, t0)).toBe('showing');
    expect(callPhase(t0, t0 + 1)).toBe('showing');
    expect(callPhase(t0, t0 + CALL_SCREEN_MS - 1)).toBe('showing');
    expect(callScreenSecondsLeft(t0, t0)).toBe(20);
    expect(callScreenSecondsLeft(t0, t0 + 19_500)).toBe(1);
  });

  it('depois some e fica só o badge por 10 s', () => {
    expect(callPhase(t0, t0 + CALL_SCREEN_MS)).toBe('waiting');
    expect(callPhase(t0, t0 + CALL_SCREEN_MS + CALL_REALERT_MS - 1)).toBe('waiting');
    expect(callScreenSecondsLeft(t0, t0 + CALL_SCREEN_MS)).toBe(0);
    expect(callRealertSecondsLeft(t0, t0 + CALL_SCREEN_MS)).toBe(10);
    expect(callRealertSecondsLeft(t0, t0 + CALL_SCREEN_MS + 9_500)).toBe(1);
  });

  it('passados 10 s volta a aparecer e repete enquanto pendente', () => {
    const cycle = CALL_SCREEN_MS + CALL_REALERT_MS;
    expect(callPhase(t0, t0 + cycle)).toBe('showing');
    expect(callPhase(t0, t0 + cycle + 5_000)).toBe('showing');
    expect(callPhase(t0, t0 + cycle + CALL_SCREEN_MS)).toBe('waiting');
    expect(callPhase(t0, t0 + cycle * 4)).toBe('showing');
    expect(callScreenSecondsLeft(t0, t0 + cycle)).toBe(20);
  });
});

describe('chamada imediata: badge e recusa', () => {
  const rows = [{ delivery_id: 'a' }, { delivery_id: 'b' }, { delivery_id: 'c' }];

  it('badge conta as pendentes dele', () => {
    expect(eligiblePending(rows, new Set())).toHaveLength(3);
    expect(pendingBadgeLabel(1)).toBe('1 corrida pendente');
    expect(pendingBadgeLabel(3)).toBe('3 corridas pendentes');
  });

  it('corrida recusada não reabre chamada nem conta no badge', () => {
    const eligible = eligiblePending(rows, new Set(['a']));
    expect(eligible.map((r) => r.delivery_id)).toEqual(['b', 'c']);
    expect(eligiblePending(rows, new Set(['a', 'b', 'c']))).toEqual([]);
  });
});
