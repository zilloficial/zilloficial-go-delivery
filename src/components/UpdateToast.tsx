import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { Button } from './ui';
import { markUpdateApplied, usePendingUpdateCount, usePublishedVersion } from '@/hooks/useAppVersion';
import { compareVersions, shouldNotifyUpdate } from '@/lib/version';

const DISMISS_KEY = 'go-delivery.update-dismissed';
const UPDATED_KEY = 'go-delivery.updated-to';

/**
 * Aviso "Nova versão disponível" — só aparece depois que o dono clica em
 * "Publicar versão" no painel (versão publicada > versão deste build).
 * Um service worker novo esperando, sozinho, NÃO avisa: é o período de
 * preview, em que só a equipe confere as modificações. A faixa é
 * dispensável e nunca trava o uso do app.
 */
export function UpdateToast() {
  const published = usePublishedVersion();
  const pending = usePendingUpdateCount();
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try { return sessionStorage.getItem(DISMISS_KEY); } catch { return null; }
  });
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    const onUpdate = (e: Event) => setWaiting((e as CustomEvent<ServiceWorker>).detail);
    window.addEventListener('go:sw-update', onUpdate);
    return () => window.removeEventListener('go:sw-update', onUpdate);
  }, []);

  if (!published || !shouldNotifyUpdate(published)) return null;
  // Chave do aviso: o build publicado (ou a versão, em servidor antigo).
  const noticeKey = published.build_id ?? published.version;
  if (dismissed === noticeKey) return null;
  // Já clicou em Atualizar para este build/versão: não avisa de novo,
  // mesmo se o reload ainda cair num build em cache.
  try {
    const updatedTo = localStorage.getItem(UPDATED_KEY);
    if (updatedTo && (updatedTo === noticeKey || compareVersions(updatedTo, published.version) >= 0)) return null;
  } catch { /* sem storage */ }

  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, noticeKey); } catch { /* sem storage */ }
    setDismissed(noticeKey);
  };

  const update = async () => {
    setUpdating(true);
    try { localStorage.setItem(UPDATED_KEY, noticeKey); } catch { /* sem storage */ }
    markUpdateApplied(published.seq);
    try {
      // Service worker novo esperando: ativa e o main.tsx recarrega no controllerchange.
      if (waiting) { waiting.postMessage({ type: 'SKIP_WAITING' }); return; }
      const regs = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
      await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
      const reg = regs[0];
      if (reg?.waiting) { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); return; }
      // Sem SW novo: limpa os caches do app shell e recarrega (o SW em si
      // continua registrado para não derrubar as notificações push).
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch { /* segue para o reload */ }
    location.reload();
  };

  return (
    <div className="fixed inset-x-3 top-3 z-[70] mx-auto flex max-w-md items-start gap-3 rounded-2xl bg-brand-black p-3 pl-4 text-white shadow-2xl safe-top">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Nova versão disponível (v{published.version}){pending > 1 ? ` · ${pending} atualizações` : ''}</p>
        {published.notes && <p className="mt-0.5 line-clamp-2 text-xs text-white/70">{published.notes}</p>}
      </div>
      <Button size="sm" loading={updating} onClick={update}><RefreshCw className="h-4 w-4" />Atualizar</Button>
      <button onClick={dismiss} aria-label="Agora não" className="mt-1 text-white/60 hover:text-white"><X className="h-4 w-4" /></button>
    </div>
  );
}
