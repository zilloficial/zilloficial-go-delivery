import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALL_SOUND_URL, MAX_RING_REPEATS, shouldRing } from './callSound';

const base = { online: true, atActiveLimit: false, offerCount: 0, pendingCount: 0, blocked: false };

describe('toque exclusivo de chamada', () => {
  it('toca com oferta ou corrida pendente, motoboy online e livre', () => {
    expect(shouldRing({ ...base, offerCount: 1 })).toBe(true);
    expect(shouldRing({ ...base, pendingCount: 2 })).toBe(true);
  });
  it('não toca sem chamada (avisos/repasse/mensalidade não entram aqui)', () => {
    expect(shouldRing(base)).toBe(false);
  });
  it('não toca offline, bloqueado ou no limite de entregas ativas', () => {
    expect(shouldRing({ ...base, online: false, offerCount: 1 })).toBe(false);
    expect(shouldRing({ ...base, blocked: true, offerCount: 1 })).toBe(false);
    expect(shouldRing({ ...base, atActiveLimit: true, pendingCount: 1 })).toBe(false);
  });
  it('com entrega ativa abaixo do limite, nova chamada ainda toca', () => {
    expect(shouldRing({ ...base, atActiveLimit: false, pendingCount: 1 })).toBe(true);
  });
  it('para ao aceitar: sem oferta/pendente, não toca mais', () => {
    expect(shouldRing({ ...base, offerCount: 0, pendingCount: 0, atActiveLimit: true })).toBe(false);
  });
  it('som padrão embutido e teto de repetições', () => {
    expect(DEFAULT_CALL_SOUND_URL.startsWith('data:audio/mpeg;base64,')).toBe(true);
    expect(MAX_RING_REPEATS).toBeGreaterThan(0);
    expect(MAX_RING_REPEATS).toBeLessThanOrEqual(10);
  });
});

/** Áudio falso que registra play/pause e dispara 'ended' sob demanda. */
class FakeAudio {
  static instances: FakeAudio[] = [];
  src = '';
  preload = '';
  volume = 1;
  muted = false;
  paused = true;
  currentTime = 0;
  playCalls = 0;
  mutedAtPlay: boolean[] = [];
  private listeners: Record<string, (() => void)[]> = {};
  constructor() { FakeAudio.instances.push(this); }
  setAttribute() { /* playsinline */ }
  load() { /* pré-carrega */ }
  addEventListener(type: string, fn: () => void) { (this.listeners[type] ??= []).push(fn); }
  emit(type: string) { (this.listeners[type] ?? []).forEach((fn) => fn()); }
  play() {
    this.playCalls += 1;
    this.mutedAtPlay.push(this.muted);
    this.paused = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
}

async function freshCallSound() {
  vi.resetModules();
  FakeAudio.instances = [];
  vi.stubGlobal('Audio', FakeAudio);
  // refreshCallSoundConfig bate na API; sem rede no teste, mantém o padrão.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('sem rede'))));
  return import('./callSound');
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('desbloqueio invisível, sem banner de teste', () => {
  it('qualquer toque no app prepara o som mudo, sem tocar audível', async () => {
    const cs = await freshCallSound();
    cs.installCallSoundUnlock();
    document.dispatchEvent(new Event('pointerdown'));
    await vi.waitFor(() => expect(cs.callSoundUnlocked()).toBe(true));
    const el = FakeAudio.instances[0];
    expect(el.playCalls).toBe(1);
    expect(el.mutedAtPlay).toEqual([true]); // preparo silencioso
    expect(el.paused).toBe(true);
    expect(el.muted).toBe(false); // pronto para tocar alto
  });

  it('chamada toca audível na hora, repete até o teto e para ao aceitar', async () => {
    const cs = await freshCallSound();
    cs.installCallSoundUnlock();
    document.dispatchEvent(new Event('pointerdown'));
    await vi.waitFor(() => expect(cs.callSoundUnlocked()).toBe(true));
    const el = FakeAudio.instances[0];

    cs.startCallSound();
    await vi.waitFor(() => expect(el.paused).toBe(false));
    expect(el.mutedAtPlay.at(-1)).toBe(false); // toque audível
    const playsAfterStart = el.playCalls;

    // Polling repetido não reinicia o toque.
    cs.startCallSound();
    expect(el.playCalls).toBe(playsAfterStart);

    // Repete ao terminar, até o teto, e então para sozinho.
    for (let i = 0; i < MAX_RING_REPEATS; i += 1) {
      el.emit('ended');
      await Promise.resolve();
    }
    expect(cs.isCallSoundRinging()).toBe(false);
    expect(el.paused).toBe(true);
  });

  it('parar (aceitou/recusou) pausa na hora e não repete', async () => {
    const cs = await freshCallSound();
    cs.startCallSound();
    const el = FakeAudio.instances[0];
    await vi.waitFor(() => expect(el.paused).toBe(false));
    cs.stopCallSound();
    expect(el.paused).toBe(true);
    const plays = el.playCalls;
    el.emit('ended');
    await Promise.resolve();
    expect(el.playCalls).toBe(plays);
  });

  it('parar limpa a Media Session: some o player da tela de bloqueio', async () => {
    const handlers: Record<string, unknown> = {};
    const mediaSession = {
      metadata: { title: 'Delivery' } as unknown,
      playbackState: 'playing',
      setPositionState: vi.fn(),
      setActionHandler: vi.fn((action: string, handler: unknown) => { handlers[action] = handler; }),
    };
    Object.defineProperty(navigator, 'mediaSession', { value: mediaSession, configurable: true });
    const cs = await freshCallSound();
    cs.startCallSound();
    const el = FakeAudio.instances[0];
    await vi.waitFor(() => expect(el.paused).toBe(false));
    cs.stopCallSound();
    expect(el.paused).toBe(true);
    expect(el.currentTime).toBe(0);
    expect(mediaSession.metadata).toBeNull();
    expect(mediaSession.playbackState).toBe('none');
    expect(mediaSession.setPositionState).toHaveBeenCalledWith();
    for (const action of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack']) {
      expect(handlers[action]).toBeNull();
    }
    // src continua carregado: remover desfaria o preparo no iPhone.
    expect(el.src).not.toBe('');
  });

  it('desbloqueio silencioso também não deixa player na tela de bloqueio', async () => {
    const mediaSession = {
      metadata: { title: 'Delivery' } as unknown,
      playbackState: 'playing',
      setPositionState: vi.fn(),
      setActionHandler: vi.fn(),
    };
    Object.defineProperty(navigator, 'mediaSession', { value: mediaSession, configurable: true });
    const cs = await freshCallSound();
    await cs.unlockCallSound();
    expect(cs.callSoundUnlocked()).toBe(true);
    expect(mediaSession.metadata).toBeNull();
    expect(mediaSession.playbackState).toBe('none');
  });
});
