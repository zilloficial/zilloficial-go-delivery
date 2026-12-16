import { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { Button } from './ui';
import { markUpdateApplied, readAppliedSeq, usePendingUpdateCount, usePublishedVersion } from '@/hooks/useAppVersion';
import { compareVersions, shouldShowUpdateBanner } from '@/lib/version';

const DISMISS_KEY = 'go-delivery.update-dismissed';
const UPDATED_KEY = 'go-delivery.updated-to';

/**
 * Aviso "Nova versão disponível" — só aparece depois que o dono clica em
 * "Publicar versão" no painel (versão publicada > versão deste build).
 * Um service worker novo esperando, sozinho, NÃO avisa. A faixa é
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

  // Chave do aviso: o build publicado (ou a versão, em servidor antigo).
  const noticeKey = published ? (published.build_id ?? published.version) : null;
  let alreadyUpdated = false;
  try {
    const updatedTo = localStorage.getItem(UPDATED_KEY);
    alreadyUpdated = !!published && !!updatedTo
      && (updatedTo === noticeKey || compareVersions(updatedTo, published.version) >= 0);
  } catch { /* sem storage */ }
  // Já clicou em Atualizar para este build/versão: não avisa de novo,
  // mesmo se o reload ainda cair num build em cache.
  // Só depois que o superadmin publica: build novo no servidor não avisa
  // ninguém, e no Admin o banner nunca aparece (lá é a tela Versão do app).
  const visible = !!published && shouldShowUpdateBanner(published, {
    isAdminRoute: location.pathname.startsWith('/admin'),
    appliedSeq: readAppliedSeq(),
  }) && dismissed !== noticeKey && !alreadyUpdated;

  // Publica a altura do banner numa variável CSS: cabeçalhos fixos
  // (landing, mapa do motoboy, admin, offline) descem esse tanto e
  // nada fica escondido atrás do aviso.
  const bannerRef = useRef<HTMLDivElement>(null);
  const [bannerH, setBannerH] = useState(0);
  useEffect(() => {
    const root = document.documentElement;
    if (!visible || !bannerRef.current) {
      root.style.setProperty('--go-top-banner', '0px');
      setBannerH(0);
      return;
    }
    const el = bannerRef.current;
    const apply = () => {
      root.style.setProperty('--go-top-banner', `${el.offsetHeight}px`);
      setBannerH(el.offsetHeight);
    };
    apply();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); root.style.setProperty('--go-top-banner', '0px'); };
  }, [visible]);

  if (!visible || !published || !noticeKey) return null;

  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, noticeKey); } catch { /* sem storage */ }
    setDismissed(noticeKey);
  };

  const update = async () => {
    setUpdating(true);
    try { localStorage.setItem(UPDATED_KEY, noticeKey); } catch { /* sem storage */ }
    markUpdateApplied(published.seq);
    const reloadFresh = () => {
      const url = new URL(window.location.href);
      url.searchParams.set('go-reload', String(Date.now()));
      window.location.replace(url.toString());
    };
    try {
      // Service worker novo esperando: ativa e o main.tsx recarrega no
      // controllerchange. Se ele não disparar (acontece no PWA do
      // iPhone), recarrega mesmo assim após o prazo — nunca tela parada.
      if (waiting) {
        waiting.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(reloadFresh, 3000);
        return;
      }
      const regs = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
      await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
      const reg = regs[0];
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(reloadFresh, 3000);
        return;
      }
      // Sem SW novo: NÃO apaga os caches (apagar removia o shell de
      // reserva e, se a rede falhasse no reload, era tela branca).
      // Recarrega com cache-bust; o SW network-first traz o index novo
      // e só troca o shell se ele for o app de verdade.
    } catch { /* segue para o reload */ }
    reloadFresh();
  };

  // Fixo no topo, mas com um espaçador da mesma altura no fluxo: a tela
  // começa abaixo do aviso (nada coberto) e o respiro superior soma a
  // safe area do iPhone — nunca fica sob o relógio/5G/bateria.
  return (
    <>
    <div aria-hidden style={{ height: bannerH }} />
    <div ref={bannerRef} className="pointer-events-none fixed inset-x-0 top-0 z-[35] px-3 pb-2 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)]">
      <div className="pointer-events-auto mx-auto flex max-w-md flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-brand-black p-3 pl-4 text-white shadow-2xl">
        <div className="min-w-0 flex-1 basis-40">
          <p className="text-sm font-semibold leading-snug">Nova versão disponível (v{published.version}){pending > 1 ? ` · ${pending} atualizações` : ''}</p>
          {published.notes && <p className="mt-0.5 line-clamp-2 text-xs text-white/70">{published.notes}</p>}
        </div>
        <Button size="sm" className="order-3 h-11 w-full shrink-0 px-4 min-[400px]:order-none min-[400px]:w-auto" loading={updating} onClick={update}><RefreshCw className="h-4 w-4" />Atualizar</Button>
        <button onClick={dismiss} aria-label="Agora não" className="order-2 -mr-1 grid h-11 w-11 shrink-0 min-[400px]:order-none place-items-center rounded-xl text-white/60 hover:bg-white/10 hover:text-white"><X className="h-5 w-5" /></button>
      </div>
    </div>
    </>
  );
}
