import { apiGet } from './api';
import chamadaPadrao from '@/assets/chamada-padrao';

/**
 * Toque exclusivo de chamada de corrida (motoboy).
 *
 * Limite honesto da web/PWA: nenhum site fura o volume zero nem o modo
 * silencioso do aparelho — quem manda no volume final é o sistema. O que
 * dá para fazer, e é feito aqui: tocar no ganho máximo do WebAudio, em
 * loop, com vibração forte junto, até aceitar/recusar/expirar. Avisos,
 * repasse e mensalidade NÃO usam este som — só chamada de corrida.
 */
export const DEFAULT_CALL_SOUND_URL = chamadaPadrao;
/** Teto de repetições por chamada: toca na chegada e repete até este limite. */
export const MAX_RING_REPEATS = 6;

export interface RingState {
  online: boolean;
  hasActiveDelivery: boolean;
  offerCount: number;
  pendingCount: number;
  /** Mensalidade vencida/bloqueado: não recebe chamada, não toca. */
  blocked: boolean;
}

/** Só chamada de corrida toca: online, livre, com oferta ou pendente nova. */
export function shouldRing(s: RingState): boolean {
  return s.online && !s.blocked && !s.hasActiveDelivery && (s.offerCount > 0 || s.pendingCount > 0);
}

let ctx: AudioContext | null = null;
let gain: GainNode | null = null;
let buffer: AudioBuffer | null = null;
let bufferUrl = '';
let source: AudioBufferSourceNode | null = null;
let repeats = 0;
let ringing = false;
let soundUrl = DEFAULT_CALL_SOUND_URL;
let configLoaded = false;

function audioCtx(): AudioContext | null {
  try {
    const Ctx = window.AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    ctx ??= new Ctx();
    if (!gain) {
      gain = ctx.createGain();
      gain.gain.value = 1; // ganho máximo
      gain.connect(ctx.destination);
    }
    return ctx;
  } catch { return null; }
}

export const callSoundUnlocked = () => !!ctx && ctx.state === 'running';

/** Desbloqueia no gesto do usuário (ficar online, tocar em testar som). */
export async function unlockCallSound(): Promise<boolean> {
  const c = audioCtx();
  if (!c) return false;
  try { await c.resume(); } catch { /* segue bloqueado */ }
  void loadBuffer();
  return c.state === 'running';
}

/** Busca o som atual (Admin pode ter trocado) sem precisar de deploy. */
export async function refreshCallSoundConfig(): Promise<string> {
  try {
    const r = await apiGet<{ url?: string }>('/call-sound');
    if (r?.url && /^https?:/.test(r.url)) soundUrl = r.url;
    configLoaded = true;
  } catch { /* mantém o padrão */ }
  return soundUrl;
}
export const callSoundConfigLoaded = () => configLoaded;
export const currentCallSoundUrl = () => soundUrl;

async function loadBuffer(): Promise<AudioBuffer | null> {
  const c = audioCtx();
  if (!c) return null;
  if (buffer && bufferUrl === soundUrl) return buffer;
  try {
    const res = await fetch(soundUrl);
    if (!res.ok) throw new Error(String(res.status));
    buffer = await c.decodeAudioData(await res.arrayBuffer());
    bufferUrl = soundUrl;
    return buffer;
  } catch {
    // Som trocado indisponível: cai para o padrão embutido.
    if (soundUrl !== DEFAULT_CALL_SOUND_URL) {
      soundUrl = DEFAULT_CALL_SOUND_URL;
      return loadBuffer();
    }
    return null;
  }
}

function vibrate() {
  try { navigator.vibrate?.([500, 200, 500, 200, 500]); } catch { /* sem suporte */ }
}

async function playOnce() {
  const c = audioCtx();
  const buf = await loadBuffer();
  if (!c || !buf || !gain || !ringing) return;
  if (c.state !== 'running') { try { await c.resume(); } catch { /* bloqueado */ } }
  stopSource();
  source = c.createBufferSource();
  source.buffer = buf;
  source.connect(gain);
  source.onended = () => {
    source = null;
    if (!ringing) return;
    repeats += 1;
    if (repeats >= MAX_RING_REPEATS) { stopCallSound(); return; }
    vibrate();
    void playOnce();
  };
  source.start();
}

function stopSource() {
  if (source) { source.onended = null; try { source.stop(); } catch { /* já parou */ } source = null; }
}

/** Começa a tocar (idempotente: polling repetido não reinicia o toque). */
export function startCallSound() {
  if (ringing) return;
  ringing = true;
  repeats = 0;
  vibrate();
  void refreshCallSoundConfig().then(() => playOnce());
}

/** Para na hora: aceitou, recusou, expirou, ficou offline ou entrou em entrega. */
export function stopCallSound() {
  ringing = false;
  repeats = 0;
  stopSource();
  try { navigator.vibrate?.(0); } catch { /* sem suporte */ }
}

export const isCallSoundRinging = () => ringing;

/** Prévia/teste (gesto do usuário): toca uma vez, sem loop. */
export async function testCallSound(): Promise<boolean> {
  const ok = await unlockCallSound();
  const c = audioCtx();
  const buf = await loadBuffer();
  if (!c || !buf || !gain) return false;
  stopSource();
  const s = c.createBufferSource();
  s.buffer = buf;
  s.connect(gain);
  s.start();
  source = s;
  return ok;
}
