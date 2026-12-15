import { useEffect, useState } from 'react';
import { apiGet, isConfigured } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { isFeatureReleased } from '@/lib/version';

export interface PublishedVersion {
  version: string;
  build_id: string | null;
  notes: string | null;
  published_at: string | null;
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
 * Feature-flag por versão para telas novas: só aparece para lojista/motoboy
 * depois que o dono publica a versão no painel; a equipe admin vê antes
 * (preview). Ex.: const mostrarNovo = useFeatureReleased('1.2.0');
 */
export function useFeatureReleased(minVersion: string): boolean {
  const { profile } = useAuth();
  const published = usePublishedVersion();
  return isFeatureReleased(minVersion, published?.version, profile?.role === 'admin');
}
