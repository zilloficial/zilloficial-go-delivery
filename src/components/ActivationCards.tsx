import { useCallback, useEffect, useState } from 'react';
import { BellRing, MapPin, Navigation } from 'lucide-react';
import { useCapabilities } from '@/hooks/useCapabilities';
import {
  GPS_DENIED_STEPS, PUSH_DENIED_STEPS, PUSH_UNSUPPORTED_STEPS,
  merchantPushGate, type PushGate,
} from '@/lib/activations';
import { enablePush, pushIsOn, pushPermission, pushTurnedOff } from '@/lib/push';
import { Button } from './ui';

/**
 * Estado das notificações do lojista neste aparelho + ativação no toque.
 * Nunca pede permissão sozinho: só quando ele toca no botão.
 */
export function useMerchantPushGate() {
  const { caps } = useCapabilities();
  const key = caps?.push ? caps.vapid_public_key : null;
  const [isOn, setIsOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => { setIsOn(await pushIsOn()); }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const gate: PushGate | null = caps === null || isOn === null ? null : merchantPushGate({
    serverPush: !!key, permission: pushPermission(), isOn, turnedOff: pushTurnedOff(),
  });

  const activate = useCallback(async () => {
    if (!key || busy) return;
    setBusy(true);
    await enablePush(key);
    await refresh();
    setBusy(false);
  }, [key, busy, refresh]);

  return { gate, busy, activate, refresh };
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-brand-muted">
      {items.map((s) => <li key={s}>{s}</li>)}
    </ol>
  );
}

/**
 * Lojista sem notificações: aviso bloqueante amigável. Trava só o chamar
 * motoboy — login, carteira/recarga e entregas em andamento seguem livres.
 */
export function MerchantPushRequiredCard({ gate, busy, onActivate }: {
  gate: PushGate; busy: boolean; onActivate: () => void;
}) {
  if (gate === 'ok' || gate === 'unavailable') return null;
  return (
    <section className="mt-4 rounded-[2rem] bg-brand-black p-5 text-white shadow-soft md:mx-auto md:max-w-xl" role="alert">
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-orange">
          <BellRing className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg font-extrabold leading-tight">Ative as notificações para chamar motoboy</p>
          <p className="mt-1 text-sm text-white/70">
            É obrigatório: sem notificações você não sabe quando o entregador aceita, chega e
            conclui — no celular e no computador. Sua carteira e suas entregas em andamento
            continuam acessíveis.
          </p>
          {gate === 'denied' && (
            <div className="mt-3 rounded-2xl bg-white/10 p-3 text-white [&_li]:text-white/80">
              <p className="text-sm font-semibold">As notificações estão bloqueadas neste navegador. Para liberar:</p>
              <Steps items={PUSH_DENIED_STEPS} />
            </div>
          )}
          {gate === 'unsupported' && (
            <div className="mt-3 rounded-2xl bg-white/10 p-3 text-white [&_li]:text-white/80">
              <Steps items={PUSH_UNSUPPORTED_STEPS} />
            </div>
          )}
        </div>
      </div>
      {gate !== 'unsupported' && (
        <Button block size="lg" className="mt-4 h-14 rounded-3xl" loading={busy} onClick={onActivate}>
          <BellRing className="h-5 w-5" />
          {gate === 'denied' ? 'Já liberei — tentar de novo' : 'Ativar notificações'}
        </Button>
      )}
    </section>
  );
}

/** Lojista sem pino da loja confirmado: confirma no mapa antes de chamar. */
export function StoreLocationRequiredCard({ hasAddress }: { hasAddress: boolean }) {
  return (
    <section className="mt-4 rounded-[2rem] bg-orange-50 p-5 ring-1 ring-orange-200 md:mx-auto md:max-w-xl" role="alert">
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-orange text-white">
          <MapPin className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg font-extrabold leading-tight">
            {hasAddress ? 'Confirme a localização da sua loja no mapa' : 'Cadastre a localização da sua loja'}
          </p>
          <p className="mt-1 text-sm text-brand-muted">
            É obrigatório para chamar motoboy: o pino salvo é o ponto que o entregador usa
            para encontrar sua loja sem se perder.
          </p>
        </div>
      </div>
      <a href="/lojista/perfil" className="mt-4 block">
        <Button block size="lg" className="h-14 rounded-3xl">
          <MapPin className="h-5 w-5" /> Confirmar localização no mapa
        </Button>
      </a>
    </section>
  );
}

/**
 * Motoboy sem GPS: não fica online. Botão pede a permissão no toque;
 * negado mostra o passo a passo (o app não contorna o navegador).
 */
export function CourierGpsRequiredCard({ denied, busy, onActivate }: {
  denied: boolean; busy: boolean; onActivate: () => void;
}) {
  return (
    <section className="mt-3 rounded-3xl bg-brand-black p-4 text-white" role="alert">
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-orange">
          <Navigation className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display font-extrabold leading-tight">Ative o GPS para ficar online</p>
          <p className="mt-1 text-sm text-white/70">
            A localização é obrigatória para receber chamadas: é ela que mostra você
            para as lojas perto de você.
          </p>
          {denied && (
            <div className="mt-3 rounded-2xl bg-white/10 p-3 [&_li]:text-white/80">
              <p className="text-sm font-semibold">A localização está bloqueada neste navegador. Para liberar:</p>
              <Steps items={GPS_DENIED_STEPS} />
            </div>
          )}
        </div>
      </div>
      <Button block size="lg" className="mt-4 h-14 rounded-3xl" loading={busy} onClick={onActivate}>
        <Navigation className="h-5 w-5" />
        {denied ? 'Já liberei — ativar GPS' : 'Ativar GPS'}
      </Button>
    </section>
  );
}
