import { apiGet } from './api';
import chamadaPadrao from '@/assets/chamada-padrao';

/**
 * Toque exclusivo de chamada de corrida (motoboy).
 *
 * Por que elemento <audio> e não WebAudio: no iPhone, o WebAudio usa a
 * categoria "ambiente" e é silenciado pela chavinha de silencioso — era
 * por isso que o toque não tocava no aparelho do dono, mesmo com o app
 * aberto e o volume alto. O elemento de mídia usa a categoria de
 * reprodução, toca com o app aberto e, depois de "preparado" num gesto
 * do usuário, pode tocar sozinho quando a corrida chega.
 *
 * Limite honesto da web/PWA: app fechado ou volume no zero continua sem
 * som customizado (push usa o som do sistema). Isso fica registrado no
 * Admin, não na cara do motoboy: sem banner, sem botão de testar — o
 * desbloqueio é invisível, em qualquer toque dele no app.
 * Avisos, repasse e mensalidade NÃO usam este som — só chamada.
 */
export const DEFAULT_CALL_SOUND_URL = chamadaPadrao;
/** Teto de repetições por chamada: toca na chegada e repete até este limite. */
export const MAX_RING_REPEATS = 6;

export interface RingState {
  online: boolean;
  atActiveLimit: boolean;
  offerCount: number;
  pendingCount: number;
  /** Mensalidade vencida/bloqueado: não recebe chamada, não toca. */
  blocked: boolean;
}

/** Só chamada toca: online, abaixo do limite de entregas ativas, com oferta/pendente. Com uma entrega ativa ele ainda pode aceitar outra (até o limite), então o toque continua. */
export function shouldRing(s: RingState): boolean {
  return s.online && !s.blocked && !s.atActiveLimit && (s.offerCount > 0 || s.pendingCount > 0);
}

let audio: HTMLAudioElement | null = null;
let repeats = 0;
let ringing = false;
let primed = false;
let unlockInstalled = false;
let soundUrl = DEFAULT_CALL_SOUND_URL;
let appliedUrl = '';
let configLoaded = false;

function audioEl(): HTMLAudioElement | null {
  try {
    if (!audio) {
      audio = new Audio();
      audio.preload = 'auto';
      audio.volume = 1;
      audio.setAttribute('playsinline', '');
      audio.src = soundUrl;
      appliedUrl = soundUrl;
      audio.addEventListener('ended', () => {
        if (!ringing) return;
        repeats += 1;
        if (repeats >= MAX_RING_REPEATS) { stopCallSound(); return; }
        vibrate();
        void playNow();
      });
    }
    return audio;
  } catch { return null; }
}

export const callSoundUnlocked = () => primed;

/**
 * Some o player da tela de bloqueio. O iPhone registra o <audio> como
 * mídia (título da página, play/pause, voltar/avançar 10s) e pausar
 * sozinho NÃO limpa isso — depois da chamada o celular ficava como se
 * estivesse tocando música. Limpar metadata/handlers e playbackState
 * 'none' encerra a sessão. O src fica carregado de propósito: remover
 * desfaria o "preparo" do elemento no iPhone e o próximo toque poderia
 * não tocar sozinho.
 */
export function clearCallMediaSession() {
  try {
    const ms = navigator.mediaSession;
    if (!ms) return;
    ms.metadata = null;
    ms.playbackState = 'none';
    try { ms.setPositionState(); } catch { /* sem posição */ }
    for (const action of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'] as MediaSessionAction[]) {
      try { ms.setActionHandler(action, null); } catch { /* ação não suportada */ }
    }
  } catch { /* sem Media Session neste aparelho */ }
}

/**
 * Prepara o elemento num gesto do usuário (qualquer toque): toca mudo e
 * pausa na hora, sem o motoboy ouvir nem ver nada. Depois disso o iPhone
 * deixa o mesmo elemento tocar sozinho quando a corrida chegar.
 */
export async function unlockCallSound(): Promise<boolean> {
  const el = audioEl();
  if (!el) return false;
  if (ringing) { void playNow(); return primed; }
  if (primed) return true;
  try {
    el.muted = true;
    await el.play();
    el.pause();
    el.currentTime = 0;
    el.muted = false;
    primed = true;
    // O preparo também registra mídia no iPhone: limpa pra não nascer
    // player na tela de bloqueio só porque o motoboy tocou no app.
    clearCallMediaSession();
  } catch {
    el.muted = false;
    primed = false;
  }
  return primed;
}

/**
 * Desbloqueio invisível: qualquer toque/clique/tecla do motoboy no app
 * prepara o toque. Sem banner e sem botão de testar.
 */
export function installCallSoundUnlock() {
  if (unlockInstalled || typeof document === 'undefined') return;
  unlockInstalled = true;
  const onGesture = () => { void unlockCallSound(); };
  document.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
  document.addEventListener('touchend', onGesture, { capture: true, passive: true });
  document.addEventListener('keydown', onGesture, { capture: true });
  // Voltou do segundo plano com chamada tocando: retoma na hora.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ringing && audio?.paused) void playNow();
  });
  window.addEventListener('go:resume', () => {
    if (ringing && audio?.paused) void playNow();
  });
}

/** Pré-carrega o som e a configuração (Admin pode ter trocado) cedo. */
export function preloadCallSound() {
  const el = audioEl();
  try { el?.load(); } catch { /* segue */ }
  void refreshCallSoundConfig();
}

/** Busca o som atual (Admin pode ter trocado) sem precisar de deploy. */
export async function refreshCallSoundConfig(): Promise<string> {
  try {
    const r = await apiGet<{ url?: string }>('/call-sound');
    if (r?.url && /^https?:/.test(r.url) && r.url !== soundUrl) {
      soundUrl = r.url;
      // Troca vale já, mas sem cortar um toque em andamento: o src novo
      // entra na próxima repetição (playNow reaplica antes de tocar).
      if (audio && !ringing) { audio.src = soundUrl; appliedUrl = soundUrl; primed = false; }
    }
    configLoaded = true;
  } catch { /* mantém o padrão */ }
  return soundUrl;
}
export const callSoundConfigLoaded = () => configLoaded;
export const currentCallSoundUrl = () => soundUrl;

function vibrate() {
  try { navigator.vibrate?.([500, 200, 500, 200, 500]); } catch { /* sem suporte (iPhone) */ }
}

async function playNow(): Promise<boolean> {
  const el = audioEl();
  if (!el || !ringing) return false;
  try {
    if (appliedUrl !== soundUrl) { el.src = soundUrl; appliedUrl = soundUrl; }
    el.muted = false;
    el.volume = 1;
    el.currentTime = 0;
    await el.play();
    primed = true;
    return true;
  } catch {
    // Sem gesto ainda neste aparelho: o próximo toque do motoboy em
    // qualquer lugar desbloqueia e o toque começa (unlockCallSound).
    primed = false;
    return false;
  }
}

/** Começa a tocar (idempotente: polling repetido não reinicia o toque). */
export function startCallSound() {
  if (ringing) return;
  ringing = true;
  repeats = 0;
  vibrate();
  // Toca já com o som em mãos; a configuração atualiza em paralelo,
  // sem segurar o toque esperando rede.
  void playNow();
  void refreshCallSoundConfig();
}

/** Para na hora: aceitou, recusou, expirou, ficou offline ou entrou em entrega. */
export function stopCallSound() {
  ringing = false;
  repeats = 0;
  if (audio) {
    try { audio.pause(); audio.currentTime = 0; } catch { /* já parado */ }
  }
  clearCallMediaSession();
  try { navigator.vibrate?.(0); } catch { /* sem suporte */ }
}

export const isCallSoundRinging = () => ringing;
