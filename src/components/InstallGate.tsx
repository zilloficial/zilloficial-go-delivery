import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { BellRing, Check, Download, MoreVertical, Share, SquarePlus, X, Zap } from 'lucide-react';
import { Mascot } from './brand';
import { Button } from './ui';
import {
  capturedInstallPrompt, installPlatform, installRefusedThisSession, isSignupPath,
  isStandalone, rememberInstallRefusal, shouldOfferInstall,
  type BeforeInstallPromptEvent, type InstallPlatform,
} from '@/lib/install';

/** Aviso de instalação ao clicar para se cadastrar (lojista/entregador).
 *  Intercepta o clique em qualquer link de cadastro (boas-vindas,
 *  landing, rodapé), oferece instalar sem bloquear: "Continuar no
 *  navegador" segue para o cadastro na hora. Recusa vale só para a
 *  sessão; já instalado nunca vê. */
export function SignupInstallGate() {
  const nav = useNavigate();
  const [target, setTarget] = useState<string | null>(null);
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [platform] = useState<InstallPlatform>(() => installPlatform(navigator.userAgent));
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    setEvt(capturedInstallPrompt());
    const ready = () => setEvt(capturedInstallPrompt());
    const done = () => { setEvt(null); setInstalled(true); };
    window.addEventListener('go-install-prompt-ready', ready);
    window.addEventListener('go-app-installed', done);
    return () => {
      window.removeEventListener('go-install-prompt-ready', ready);
      window.removeEventListener('go-app-installed', done);
    };
  }, []);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank') return;
      let pathname: string;
      try { pathname = new URL(anchor.href, window.location.href).pathname.replace(/\/+$/, ''); }
      catch { return; }
      if (!isSignupPath(pathname)) return;
      if (!shouldOfferInstall({ standalone: isStandalone(), refusedThisSession: installRefusedThisSession() })) return;
      e.preventDefault();
      setInstalled(false);
      setTarget(pathname);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  if (!target) return null;

  const continueSignup = () => { const to = target; setTarget(null); nav(to); };
  const refuseAndContinue = () => { rememberInstallRefusal(); continueSignup(); };
  const installNow = async () => {
    if (!evt) return;
    try {
      await evt.prompt();
      const choice = await evt.userChoice.catch(() => null);
      setEvt(null);
      if (choice?.outcome === 'accepted') setInstalled(true);
      else refuseAndContinue();
    } catch { refuseAndContinue(); }
  };

  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        className="fixed inset-0 z-[80] grid place-items-end bg-black/60 px-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] sm:place-items-center"
        role="dialog" aria-modal="true" aria-label="Instale o GO Delivery">
        <motion.div initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }}
          className="relative max-h-full w-full max-w-md overflow-y-auto rounded-3xl bg-brand-black p-5 pb-6 text-white shadow-2xl">
          <button onClick={refuseAndContinue} className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-full bg-white/10 text-white/70" aria-label="Fechar e continuar o cadastro">
            <X className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-3 pr-10">
            <Mascot art="acenando" className="h-20 shrink-0" />
            <div className="min-w-0">
              <p className="font-display text-xl font-bold leading-tight">Instale o GO Delivery</p>
              <p className="mt-1 text-sm text-white/60">Antes de se cadastrar, deixe o app na tela inicial: abre rápido, em tela cheia e avisa dos chamados.</p>
            </div>
          </div>

          <ul className="mt-4 grid grid-cols-2 gap-2 text-sm font-semibold">
            <li className="flex items-center gap-2 rounded-2xl bg-white/10 px-3 py-2.5"><Zap className="h-4 w-4 shrink-0 text-brand-orange" /> Abre num toque</li>
            <li className="flex items-center gap-2 rounded-2xl bg-white/10 px-3 py-2.5"><BellRing className="h-4 w-4 shrink-0 text-brand-orange" /> Aviso de chamado</li>
          </ul>

          {installed ? (
            <div className="mt-5 rounded-2xl bg-emerald-500/15 p-4 text-sm font-semibold text-emerald-300">
              Pronto, app instalado! Agora é só terminar o cadastro.
            </div>
          ) : platform === 'ios' ? (
            <ol className="mt-5 space-y-3">
              <Step n={1} icon={<Share className="h-5 w-5" />}>Toque em <b className="text-white">Compartilhar</b>, o quadrado com a seta para cima.</Step>
              <Step n={2} icon={<SquarePlus className="h-5 w-5" />}>Role a lista e toque em <b className="text-white">Adicionar à Tela de Início</b>.</Step>
              <Step n={3} icon={<Check className="h-5 w-5" />}>Toque em <b className="text-white">Adicionar</b> e o ícone aparece na tela inicial.</Step>
            </ol>
          ) : evt ? (
            <Button size="lg" block className="mt-5" onClick={installNow}>
              <Download className="h-5 w-5" /> Instalar agora
            </Button>
          ) : (
            <ol className="mt-5 space-y-3">
              <Step n={1} icon={<MoreVertical className="h-5 w-5" />}>Toque no menu <b className="text-white">⋮</b> do navegador, no canto da tela.</Step>
              <Step n={2} icon={<Download className="h-5 w-5" />}>Toque em <b className="text-white">Instalar aplicativo</b> ou <b className="text-white">Adicionar à tela inicial</b>.</Step>
              <Step n={3} icon={<Check className="h-5 w-5" />}>Confirme em <b className="text-white">Instalar</b> e pronto.</Step>
            </ol>
          )}

          <Button size="lg" block variant={installed || evt ? 'outlineDark' : undefined}
            className={installed || evt ? 'mt-3' : 'mt-5'}
            onClick={installed ? continueSignup : refuseAndContinue}>
            {installed ? 'Continuar o cadastro' : platform === 'ios' || !evt ? 'Já instalei, continuar o cadastro' : 'Continuar no navegador'}
          </Button>
          {!installed && (platform === 'ios' || !evt) && (
            <button onClick={refuseAndContinue} className="mt-2 w-full py-2 text-sm font-bold text-white/60">
              Continuar sem instalar
            </button>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}

function Step({ n, icon, children }: { n: number; icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-go-gradient font-display text-sm font-bold text-white">{n}</span>
      <p className="pt-1.5 text-sm text-white/80">{children}</p>
      <span className="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 text-brand-orange">{icon}</span>
    </li>
  );
}
