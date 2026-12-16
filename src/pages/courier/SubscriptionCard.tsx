import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BadgeCheck, CalendarClock, ChevronRight, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { brl } from '@/lib/format';
import { dateBR, type CourierSubscription, type MonetizationPublic } from '@/lib/monetization';
import { cn } from '@/lib/cn';

export const BLOCKED_MESSAGE =
  'Mensalidade vencida. Pague e volte a receber chamados.';

/**
 * Card da assinatura na home/ganhos do entregador. Busca o estado real em
 * GET /courier/me/subscription (dias grátis vêm de /monetization/public,
 * configuráveis pelo admin — nunca fixos no front); se a API ainda não
 * responder, não mostra nada (sem inventar status). Vencida/bloqueada:
 * mensagem exata + botão "Regularizar agora" — saldo, histórico e perfil
 * seguem acessíveis.
 */
export function SubscriptionCard({ dark = false }: { dark?: boolean }) {
  const [sub, setSub] = useState<CourierSubscription | null>(null);
  const [trialDays, setTrialDays] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    apiGet<CourierSubscription>('/courier/me/subscription')
      .then((r) => { if (alive) setSub(r); })
      .catch(() => { if (alive) setSub(null); });
    apiGet<MonetizationPublic>('/monetization/public', { auth: false })
      .then((r) => { if (alive) setTrialDays(r.subscription?.trial_days ?? null); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  if (!sub) return null;
  const blocked = sub.blocked;
  const days = sub.days_remaining;

  return (
    <section aria-label="Minha Assinatura" className={cn(
      'rounded-[2rem] p-5',
      blocked
        ? 'border border-red-500/40 bg-red-500/10'
        : dark ? 'border border-white/10 bg-white/[0.04] text-white' : 'bg-brand-black text-white shadow-soft',
    )}>
      <div className="flex items-start gap-3">
        <span className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-2xl',
          blocked ? 'bg-red-500/15 text-red-500' : 'bg-go-gradient text-white')}>
          {blocked ? <TriangleAlert className="h-5 w-5" /> : <BadgeCheck className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className={cn('font-display font-extrabold leading-tight',
            blocked && !dark && 'text-red-700', blocked && dark && 'text-red-300')}>
            {blocked
              ? BLOCKED_MESSAGE
              : sub.access_level === 'free'
                ? 'Nível Grátis: você recebe chamados sem mensalidade.'
                : sub.trial
                ? trialDays
                  ? `Você está aproveitando seus ${trialDays} dias grátis!`
                  : 'Você está aproveitando seu período gratuito!'
                : '100% das suas entregas são suas.'}
          </p>
          {!blocked && (
            <p className="mt-1 text-sm text-white/65">
              {sub.access_level === 'free'
                ? <>100% das suas entregas são suas.</>
                : sub.trial
                  ? <>Faltam {days ?? '—'} {days === 1 ? 'dia' : 'dias'} para o término do seu período gratuito.</>
                  : <>Nível Pro: faça entregas ilimitadas por apenas {brl(sub.price_cents)} por mês.</>}
            </p>
          )}
          {!blocked && sub.access_level !== 'free' && (sub.next_due_at || sub.trial_ends_at) && (
            <p className="mt-1 flex items-center gap-1 text-xs text-white/50">
              <CalendarClock className="h-3.5 w-3.5" />
              {sub.trial ? 'Grátis até' : 'Próximo vencimento'}: {dateBR(sub.trial ? sub.trial_ends_at : sub.next_due_at)}
              {days != null && !sub.trial && ` · faltam ${days} ${days === 1 ? 'dia' : 'dias'}`}
            </p>
          )}
        </div>
        {!blocked && (
          <Link to="/entregador/assinatura" aria-label="Abrir Minha Assinatura"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 text-white/80">
            <ChevronRight className="h-5 w-5" />
          </Link>
        )}
      </div>
      {blocked && sub.payments_enabled === false && (
        <p className="mt-3 text-sm text-red-600">
          A cobrança da assinatura está desativada no momento — fale com a GO Delivery para regularizar.
        </p>
      )}
      {blocked ? (
        <Link to="/entregador/assinatura" className="mt-4 block">
          <Button block size="lg">Regularizar agora</Button>
        </Link>
      ) : (
        <Link to="/entregador/assinatura" className="mt-3 inline-block text-sm font-bold text-brand-orange">
          Minha Assinatura
        </Link>
      )}
    </section>
  );
}
