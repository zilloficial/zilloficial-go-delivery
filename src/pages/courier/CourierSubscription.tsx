import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BadgeCheck, CalendarClock, Check, Infinity as InfinityIcon, Receipt, RefreshCw, TriangleAlert, Wallet,
} from 'lucide-react';
import { BottomNav, courierAction, courierNav, Page } from '@/components/layout';
import { Mascot } from '@/components/brand';
import { ChargeResult, PayMethodPicker } from '@/components/monetization';
import { Alert, Badge, Button, Card, Skeleton } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import {
  dateBR, isPaymentsNotConfigured, METHOD_LABEL, PAYMENTS_NOT_CONFIGURED_MSG, PAYMENT_STATUS_LABEL,
  type CourierSubscription as Sub, type MonetizationPublic, type PayMethod, type PaymentCharge,
} from '@/lib/monetization';
import { CourierHero } from './ui';
import { BLOCKED_MESSAGE } from './SubscriptionCard';
import { cn } from '@/lib/cn';

const BENEFITS = [
  'Receba chamados de entregas e fique online quando quiser',
  '100% do valor de cada entrega é seu, sem comissão por corrida',
  'Entregas ilimitadas no mês, sem limite de corridas',
  'Ganho disponível no saldo assim que finaliza a entrega',
];

export default function CourierSubscription() {
  const [sub, setSub] = useState<Sub | null>(null);
  const [trialDays, setTrialDays] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<PayMethod>('pix');
  const [busy, setBusy] = useState<'pay' | 'cancel' | null>(null);
  const [charge, setCharge] = useState<PaymentCharge | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'orange'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setSub(await apiGet<Sub>('/courier/me/subscription'));
    } catch (e) {
      setError(errorMessage(e));
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    apiGet<MonetizationPublic>('/monetization/public', { auth: false })
      .then((r) => setTrialDays(r.subscription?.trial_days ?? null))
      .catch(() => undefined);
  }, []);

  const pay = async () => {
    setBusy('pay'); setMsg(null); setCharge(null);
    try {
      const r = await apiPost<PaymentCharge>('/courier/me/subscription/pay', { method });
      setCharge(r);
      if (['paid', 'confirmed', 'approved'].includes(r.status)) {
        setMsg({ tone: 'green', text: 'Assinatura paga! Você já pode receber entregas.' });
        await load();
      }
    } catch (e) {
      setMsg(isPaymentsNotConfigured(e)
        ? { tone: 'orange', text: PAYMENTS_NOT_CONFIGURED_MSG }
        : { tone: 'red', text: errorMessage(e) });
    }
    setBusy(null);
  };

  const cancelAutoRenew = async () => {
    if (!confirm('Cancelar a renovação automática? Você continua recebendo entregas até o fim do período já pago.')) return;
    setBusy('cancel'); setMsg(null);
    try {
      await apiPost('/courier/me/subscription/cancel-auto-renew', {});
      setMsg({ tone: 'green', text: 'Renovação automática cancelada.' });
      await load();
    } catch (e) {
      setMsg({ tone: 'red', text: errorMessage(e) });
    }
    setBusy(null);
  };

  const days = sub?.days_remaining;
  const progress = Math.min(100, Math.max(0, sub?.progress_percent ?? 0));

  return (
    <div className="min-h-dvh bg-white">
      <CourierHero title="Minha Assinatura" subtitle="Cadastro gratuito — para receber chamados, assinatura ativa">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0 pb-1">
            <p className="font-display text-2xl font-extrabold leading-tight">100% das suas entregas são suas.</p>
            <p className="mt-1 text-sm text-white/65">
              {sub
                ? <>Faça entregas ilimitadas por apenas <b className="text-white">{brl(sub.price_cents)} por mês</b>.</>
                : 'Faça entregas ilimitadas, sem comissão por corrida.'}
            </p>
          </div>
          <Mascot art="estrela" className="h-32 shrink-0 sm:h-40" />
        </div>
      </CourierHero>

      <Page className="pt-4">
        {loading ? (
          <div className="space-y-3"><Skeleton className="h-44" /><Skeleton className="h-32" /></div>
        ) : error || !sub ? (
          <Card className="text-center">
            <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
            <p className="mt-2 font-bold">Não foi possível carregar sua assinatura</p>
            <p className="mt-1 text-sm text-brand-muted">{error}</p>
            <Button className="mt-4" onClick={load}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
          </Card>
        ) : (
          <>
            {sub.blocked && (
              <Alert tone="red" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
                <b>{BLOCKED_MESSAGE}</b>
                <span className="mt-1 block">Seu saldo, histórico e perfil continuam acessíveis normalmente.</span>
              </Alert>
            )}
            {sub.trial && !sub.blocked && (
              <Alert tone="green" icon={<BadgeCheck className="h-5 w-5 shrink-0" />}>
                <b>{trialDays
                  ? `Você está aproveitando seus ${trialDays} dias grátis!`
                  : 'Você está aproveitando seu período gratuito!'}</b>
                <span className="mt-1 block">
                  Faltam {days ?? '—'} {days === 1 ? 'dia' : 'dias'} para o término do seu período gratuito.
                </span>
              </Alert>
            )}
            {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

            <Card className={cn('p-5', (sub.blocked || sub.trial) && 'mt-4')}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-sm text-brand-muted">{sub.plan_name || 'Plano do entregador'}</p>
                  <p className="font-display text-4xl font-extrabold">
                    {brl(sub.price_cents)}<span className="text-base font-semibold text-brand-muted">/mês</span>
                  </p>
                </div>
                <Badge tone={sub.blocked ? 'red' : sub.trial ? 'yellow' : 'green'}>{sub.status_label}</Badge>
              </div>

              <div className="mt-5">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-brand-muted">Período atual</span>
                  <span>{days != null ? `${days} ${days === 1 ? 'dia restante' : 'dias restantes'}` : '—'}</span>
                </div>
                <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-black/5" role="progressbar"
                  aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}
                  aria-label="Progresso do período da assinatura">
                  <div className={cn('h-full rounded-full transition-all', sub.blocked ? 'bg-red-500' : 'bg-go-gradient')}
                    style={{ width: `${progress}%` }} />
                </div>
              </div>

              <dl className="mt-5 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                <div className="rounded-2xl bg-brand-bg p-3">
                  <dt className="text-xs text-brand-muted">Início</dt>
                  <dd className="mt-0.5 font-bold">{dateBR(sub.started_at ?? sub.current_period_start)}</dd>
                </div>
                <div className="rounded-2xl bg-brand-bg p-3">
                  <dt className="text-xs text-brand-muted">{sub.trial ? 'Fim do grátis' : 'Próximo vencimento'}</dt>
                  <dd className="mt-0.5 font-bold">{dateBR(sub.trial ? sub.trial_ends_at : sub.next_due_at ?? sub.current_period_end)}</dd>
                </div>
                <div className="rounded-2xl bg-brand-bg p-3">
                  <dt className="text-xs text-brand-muted">Dias restantes</dt>
                  <dd className="mt-0.5 font-bold">{days ?? '—'}</dd>
                </div>
                <div className="rounded-2xl bg-brand-bg p-3">
                  <dt className="text-xs text-brand-muted">Renovação automática</dt>
                  <dd className="mt-0.5 font-bold">{sub.auto_renew ? 'Ativada' : 'Desativada'}</dd>
                </div>
              </dl>

              <ul className="mt-5 space-y-2 text-sm">
                {BENEFITS.map((b) => (
                  <li key={b} className="flex items-start gap-2.5">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-orange-50 text-brand-orange">
                      <Check className="h-3.5 w-3.5" />
                    </span>{b}
                  </li>
                ))}
              </ul>
              <p className="mt-4 flex items-center gap-2 text-xs text-brand-muted">
                <InfinityIcon className="h-4 w-4 text-brand-orange" />
                O cadastro é gratuito. Sem assinatura ativa (ou fora do período grátis), você não recebe chamados de corridas.
              </p>
            </Card>

            <Card className="mt-4 p-5">
              <h2 className="flex items-center gap-2 font-display text-lg font-extrabold">
                <Wallet className="h-5 w-5 text-brand-orange" />
                {sub.blocked ? 'Regularizar mensalidade' : sub.trial ? 'Assinar agora' : 'Pagar / renovar'}
              </h2>
              <p className="mt-1 text-sm text-brand-muted">
                {brl(sub.price_cents)} por mês, sem comissão por corrida. Escolha como pagar:
              </p>
              <div className="mt-4"><PayMethodPicker value={method} onChange={setMethod} /></div>
              <Button block size="lg" className="mt-4" loading={busy === 'pay'} onClick={pay}>
                {sub.blocked ? 'Regularizar agora' : 'Pagar'} · {brl(sub.price_cents)}
              </Button>
              {charge && <div className="mt-4"><ChargeResult charge={charge} totalCents={sub.price_cents} /></div>}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={load}>
                  <RefreshCw className="h-4 w-4" /> Atualizar status
                </Button>
                {sub.auto_renew && (
                  <Button variant="danger" size="sm" loading={busy === 'cancel'} onClick={cancelAutoRenew}>
                    Cancelar renovação automática
                  </Button>
                )}
              </div>
              <p className="mt-3 flex items-center gap-1.5 text-xs text-brand-muted">
                <CalendarClock className="h-3.5 w-3.5" />
                {sub.auto_renew
                  ? 'Com a renovação automática ativada, a próxima mensalidade é cobrada no vencimento.'
                  : 'Sem renovação automática: pague manualmente antes do vencimento para não parar de receber entregas.'}
              </p>
            </Card>

            <h2 className="mb-2 mt-6 flex items-center gap-2 font-display text-lg font-extrabold">
              <Receipt className="h-5 w-5 text-brand-orange" /> Histórico de pagamentos
            </h2>
            {sub.payments?.length ? (
              <Card className="divide-y divide-black/5 p-2">
                {sub.payments.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{METHOD_LABEL[p.method] ?? p.method}</p>
                      <p className="text-xs text-brand-muted">
                        {dateTime(p.paid_at ?? p.created_at)}
                        {p.receipt_url && (
                          <> · <a href={p.receipt_url} target="_blank" rel="noopener noreferrer"
                            className="font-semibold text-brand-orange">Comprovante</a></>
                        )}
                      </p>
                    </div>
                    <Badge tone={['paid', 'confirmed', 'approved'].includes(p.status) ? 'green' : p.status === 'pending' ? 'yellow' : 'gray'}>
                      {PAYMENT_STATUS_LABEL[p.status] ?? p.status}
                    </Badge>
                    <p className="font-display font-bold">{brl(p.amount_cents)}</p>
                  </div>
                ))}
              </Card>
            ) : (
              <Card><p className="text-sm text-brand-muted">Nenhum pagamento de mensalidade ainda.</p></Card>
            )}

            <p className="mt-6 text-center text-sm text-brand-muted">
              <Link to="/entregador/ganhos" className="font-semibold text-brand-orange">Ver meu saldo e ganhos</Link>
              {' · '}
              <Link to="/entregador/perfil" className="font-semibold text-brand-orange">Meu perfil</Link>
            </p>
          </>
        )}
      </Page>
      <BottomNav items={courierNav} action={courierAction} />
    </div>
  );
}
