import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from './ui';

/** Mostra aviso quando um novo service worker (nova versão do app) está pronto. */
export function UpdateToast() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  useEffect(() => {
    const onUpdate = (e: Event) => setWaiting((e as CustomEvent<ServiceWorker>).detail);
    window.addEventListener('go:sw-update', onUpdate);
    return () => window.removeEventListener('go:sw-update', onUpdate);
  }, []);
  if (!waiting) return null;
  return (
    <div className="fixed inset-x-3 top-3 z-[70] mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-brand-black p-3 pl-4 text-white shadow-2xl safe-top">
      <span className="flex-1 text-sm">Nova versão do GO Delivery disponível.</span>
      <Button size="sm" onClick={() => { waiting.postMessage({ type: 'SKIP_WAITING' }); }}><RefreshCw className="h-4 w-4" />Atualizar</Button>
    </div>
  );
}
