import { useEffect, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { useAuth } from '@/context/AuthProvider';
import { useCapabilities } from '@/hooks/useCapabilities';
import { enablePush, markPushAsked, pushAlreadyAsked, pushPermission, syncPushSubscription } from '@/lib/push';
import { Button } from './ui';

/**
 * Notificações push: pede UMA vez, na primeira entrada logado (lojista ou
 * motoboy). Aceitou, nunca mais pergunta e a inscrição se renova em silêncio
 * a cada abertura. Recusou ou fechou, não insiste — resta o botão discreto
 * em Perfil › Ativar notificações push.
 * No iPhone sem instalar, PushManager não existe: não marca como pedido,
 * para perguntar depois que o app estiver na tela inicial.
 */
export function PushPromptOnce() {
  const { profile } = useAuth();
  const { caps } = useCapabilities();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const role = profile?.role;
  const key = caps?.push ? caps.vapid_public_key : null;

  useEffect(() => {
    if (!key || (role !== 'merchant' && role !== 'courier')) return;
    const perm = pushPermission();
    if (perm === 'granted') { void syncPushSubscription(key); return; }
    if (perm === 'default' && !pushAlreadyAsked()) {
      const t = setTimeout(() => setOpen(true), 1200);
      return () => clearTimeout(t);
    }
  }, [key, role]);

  if (!open || !key) return null;

  const dismiss = () => { markPushAsked(); setOpen(false); };
  const accept = async () => {
    setBusy(true);
    await enablePush(key);
    setBusy(false);
    setOpen(false);
  };

  return (
    <div className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom,0px)+5.75rem)] z-[70] mx-auto max-w-md rounded-3xl bg-brand-black p-4 text-white shadow-2xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:mx-0">
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-orange">
          <BellRing className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-bold">Ativar notificações?</p>
          <p className="mt-0.5 text-sm text-white/70">
            {role === 'courier'
              ? 'Receba na hora quando uma nova entrega chamar, mesmo com o app fechado e a tela bloqueada.'
              : 'Saiba na hora quando o entregador aceitar, chegar e concluir a entrega, mesmo com a tela bloqueada.'}
          </p>
          <p className="mt-1 text-xs text-white/50">
            Ao ativar, permita também na tela de bloqueio (Configurações do celular › Notificações › GO Delivery).
            Depois você liga e desliga quando quiser em Perfil › Notificações.
          </p>
        </div>
        <button onClick={dismiss} aria-label="Agora não" className="-mr-2 -mt-2 grid h-11 w-11 shrink-0 place-items-center rounded-full text-white/60 hover:bg-white/10 hover:text-white">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="mt-4 flex gap-2">
        <Button variant="outline" className="flex-1 border-white/25 bg-transparent text-white hover:bg-white/10" onClick={dismiss}>
          Agora não
        </Button>
        <Button className="flex-1" loading={busy} onClick={accept}>Ativar</Button>
      </div>
    </div>
  );
}
