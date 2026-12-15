import { useCallback, useEffect, useState } from 'react';
import { apiGet, isConfigured } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import {
  BUILD_ID, hasUpdateAvailable, isFeatureReleased, pendingUpdateCount, shouldNotifyUpdate,
} from '@/lib/version';
import {
  PREVIEW_EVENT, clearPreview, isPreviewFor, readPreview, writePreview, type PreviewState,
} from '@/lib/preview';

export interface PublishedVersion {
  version: string;
  build_id: string | null;
  notes: string | null;
  published_at: string | null;
  /** Sobe a cada publicação do dono; base da contagem do badge. */
  seq?: number | null;
}

// Uma consulta compartilhada por todos os componentes, com validade curta
// para o clique em "Publicar versão" aparecer sem recarregar o app.
let cache: { at: number; value: PublishedVersion } | null = null;
let inflight: Promise<PublishedVersion | null> | null = null;
const TTL_MS = 60_000;

export function fetchPublishedVersion(force = false): Promise<PublishedVersion | null> {
  if (!isConfigured) return Promise.resolve(null);
  if (!force && cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.value);
  if (!inflight) {
    inflight = apiGet<PublishedVersion>('/app-version', { auth: false })
      .then((r) => {
        cache = { at: Date.now(), value: r };
        return r;
      })
      .catch(() => null) // backend antigo/fora do ar: sem aviso, sem travar o app
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/** Versão publicada no servidor (null enquanto não sabe). Recheck a cada 5 min e ao voltar à aba. */
export function usePublishedVersion(): PublishedVersion | null {
  const [published, setPublished] = useState<PublishedVersion | null>(cache?.value ?? null);
  useEffect(() => {
    let alive = true;
    const load = (force = false) => {
      fetchPublishedVersion(force).then((r) => { if (alive && r) setPublished(r); });
    };
    load();
    const t = setInterval(() => load(true), 5 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return published;
}

/**
 * Modo Prévia do Super Admin (Admin › Versão do app › "Ver prévia"):
 * ligado só na conta dele e neste aparelho/build, libera as feature flags
 * só para ele conferir as mudanças antes de publicar. Sem prévia, ele vê
 * o app como usuário comum. Publicou (nada mais aguardando), desliga só.
 * Usuário comum nunca entra: a flag é amarrada ao id da conta que ligou.
 */
export function usePreviewMode() {
  const { profile } = useAuth();
  const published = usePublishedVersion();
  const [state, setState] = useState<PreviewState | null>(readPreview);
  useEffect(() => {
    const sync = () => setState(readPreview());
    window.addEventListener(PREVIEW_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(PREVIEW_EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  const active = profile?.role === 'admin' && isPreviewFor(state, profile.id, BUILD_ID);
  useEffect(() => {
    // Publicou: o build atual virou o publicado, prévia não faz mais sentido.
    if (active && published && !hasUpdateAvailable(published)) clearPreview();
  }, [active, published]);
  const enable = useCallback(() => {
    if (profile?.role === 'admin') writePreview({ userId: profile.id, buildId: BUILD_ID });
  }, [profile]);
  const disable = useCallback(() => clearPreview(), []);
  return { active, enable, disable };
}

/**
 * Feature-flag por versão para telas novas: só aparece para lojista/motoboy
 * depois que o dono publica a versão no painel. Antes disso, só o Super
 * Admin em modo Prévia enxerga. Para marcar uma mudança nova para prévia,
 * envolva o trecho novo com a próxima versão:
 *   const mostrarNovo = useFeatureReleased('1.4.0');
 *   {mostrarNovo ? <TelaNova /> : <TelaAtual />}
 * suba a versão no package.json, faça o deploy e confira em "Ver prévia".
 */
export function useFeatureReleased(minVersion: string): boolean {
  const published = usePublishedVersion();
  const { active: preview } = usePreviewMode();
  return isFeatureReleased(minVersion, published?.version, preview);
}

const APPLIED_SEQ_KEY = 'go-delivery.applied-seq';

function readAppliedSeq(): number | null {
  try {
    const v = localStorage.getItem(APPLIED_SEQ_KEY);
    const n = v == null ? NaN : Number(v);
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

/** Marca a sequência como aplicada neste aparelho (clique em Atualizar). */
export function markUpdateApplied(seq: number | null | undefined): void {
  if (seq == null) return;
  try { localStorage.setItem(APPLIED_SEQ_KEY, String(seq)); } catch { /* sem storage */ }
}

/**
 * Número do badge de atualizações: quantas publicações faltam aplicar
 * neste aparelho. Aparelho em dia grava a sequência atual; aparelho sem
 * registro que já está atrás começa contando 1. Também prefixa "(n)" no
 * título da aba do navegador enquanto houver atualização pendente.
 */
export function usePendingUpdateCount(): number {
  const published = usePublishedVersion();
  const [appliedSeq, setAppliedSeq] = useState<number | null>(readAppliedSeq);
  useEffect(() => {
    if (!published || published.seq == null) return;
    if (!shouldNotifyUpdate(published)) {
      // Rodando o build publicado: em dia, badge zerado daqui para frente.
      if (appliedSeq !== published.seq) { markUpdateApplied(published.seq); setAppliedSeq(published.seq); }
    } else if (appliedSeq == null) {
      // Primeira vez com atualização pendente: base para contar as próximas.
      markUpdateApplied(published.seq - 1); setAppliedSeq(published.seq - 1);
    }
  }, [published, appliedSeq]);
  const count = pendingUpdateCount(published, appliedSeq);
  useEffect(() => {
    if (location.pathname.startsWith('/admin')) return;
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = count > 0 ? `(${count}) ${base}` : base;
  }, [count]);
  return count;
}
