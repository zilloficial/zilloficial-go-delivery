import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BadgeCheck, CalendarClock, Check, Infinity as InfinityIcon, Receipt, RefreshCw, TriangleAlert, Wallet,
} from 'lucide-react';
import { BottomNav, courierAction, courierNav, Page } from '@/components/layout';
import { Mascot } from '@/components/brand';
import {
  ChargeResult, CheckoutWaiting, InfinitePayNote, PayMethodPicker,
  useCheckoutReturn, usePaymentPolling,
} from '@/components/monetization';
import { Alert, Badge, Button, Card, Skeleton } from '@/components/ui';
import { Pagination, usePagination } from '@/components/Pagination';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import {
  dateBR, isConfirmedStatus, METHOD_LABEL, paymentErrorMessage, PAYMENT_STATUS_LABEL,
  type CourierSubscription as Sub, type MonetizationPublic, type PayMethod, type PaymentCharge,
  type RechargeStatus, type SubscriptionPaymentStatus,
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

/** Cobrança InfinitePay em espera de confirmação (gerada aqui ou retorno do checkout). */
interface WaitState {
  key: string;
  kind: 'recharge' | 'subscription';
  initialStatus: string;
  checkoutUrl: string | null;
  expiresAt: string | null;
  totalCents: number | null;
  captureMethod: string | null;
  receiptUrl: string | null;
  fromReturn: boolean;
}

export default function CourierSubscription() {
  const [sub, setSub] = useState<Sub | null>(null);
  const paymentsPage = usePagination(sub?.payments ?? []);
  const [trialDays, setTrialDays] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<PayMethod>('pix');
  const [busy, setBusy] = useState<'pay' | 'cancel' | null>(null);
  const [charge, setCharge] = useState<PaymentCharge | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'orange'; text: string } | null>(null);
  const [wait, setWait] = useState<WaitState | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const waitRef = useRef<HTMLDivElement>(null);
  const confirmedKeyRef = useRef<string | null>(null);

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

  // Espera InfinitePay: polling até o webhook confirmar ("Pago ✅" e o
  // bloqueio liberado na própria tela, sem recarregar).
  const polling = usePaymentPolling({
    pollKey: wait?.key ?? null,
    initialStatus: wait?.initialStatus,
    expiresAt: wait?.expiresAt,
    fetchStatus: async () => {
      if (!wait) throw new Error('sem cobrança em espera');
      if (wait.kind === 'recharge') {
        const s = await apiGet<RechargeStatus>(`/merchant/recharge/${encodeURIComponent(wait.key)}`);
        return {
          status: s.status, expires_at: s.expires_at, checkout_url: s.checkout_url,
          capture_method: s.capture_method, total_cents: s.total_cents,
          subscription: undefined as Sub | undefined,
        };
      }
      const s = await apiGet<SubscriptionPaymentStatus>(
        `/courier/me/subscription/payments/${encodeURIComponent(wait.key)}`);
      return {
        status: s.status, expires_at: s.expires_at, checkout_url: s.checkout_url,
        capture_method: s.capture_method, total_cents: s.amount_cents,
        subscription: s.subscription,
      };
    },
    onStatus: (s) => {
      setWait((w) => (w ? {
        ...w,
        checkoutUrl: s.checkout_url ?? w.checkoutUrl,
        expiresAt: s.expires_at ?? w.expiresAt,
        captureMethod: s.capture_method ?? w.captureMethod,
        totalCents: s.total_cents ?? w.totalCents,
      } : w));
      if (s.subscription) setSub(s.subscription);
      if (isConfirmedStatus(s.status) && wait && confirmedKeyRef.current !== wait.key) {
        confirmedKeyRef.current = wait.key;
        setMsg({
          tone: 'green',
          text: wait.kind === 'subscription'
            ? 'Pago ✅ Assinatura ativa — você já pode receber entregas.'
            : 'Pago ✅ Pagamento confirmado.',
        });
        void load();
      }
    },
  });

  // Retorno do checkout (redirect_url): repassa os params uma vez ao
  // servidor e, se ainda pendente, entra na mesma tela de espera.
  const checkoutReturn = useCheckoutReturn((r, p) => {
    setWait({
      key: p.order_nsu,
      kind: r.kind === 'recharge' ? 'recharge' : 'subscription',
      initialStatus: r.status,
      checkoutUrl: null,
      expiresAt: null,
      totalCents: null,
      captureMethod: p.capture_method ?? null,
      receiptUrl: p.receipt_url ?? null,
      fromReturn: true,
    });
    if (isConfirmedStatus(r.status)) {
      confirmedKeyRef.current = p.order_nsu;
      setMsg({ tone: 'green', text: 'Pago ✅ Assinatura ativa — você já pode receber entregas.' });
      void load();
    }
  });

  useEffect(() => {
    if (wait) waitRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [wait?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // payments_enabled presente = servidor já cobra via InfinitePay (sem
  // escolha Pix/cartão aqui: quem oferece os dois é o checkout).
  const infinitepayMode = sub?.payments_enabled !== undefined;
  const paymentsBlocked = sub?.payments_enabled === false;

  const pay = async () => {
    if (paymentsBlocked) return;
    setBusy('pay'); setMsg(null); setCharge(null); setWait(null);
    try {
      const r = await apiPost<PaymentCharge>('/courier/me/subscription/pay',
        infinitepayMode ? {} : { method });
      const chargeId = r.payment_id ?? r.recharge_id;
      if (r.checkout_url && chargeId) {
        // Não abre sozinho (popup/PWA): a espera fica nesta tela e o botão
        // "Pagar com Pix ou cartão" abre o checkout em nova aba.
        setWait({
          key: chargeId, kind: 'subscription', initialStatus: r.status,
          checkoutUrl: r.checkout_url, expiresAt: r.expires_at ?? null,
          totalCents: r.amount_cents ?? sub?.price_cents ?? null,
          captureMethod: r.capture_method ?? null, receiptUrl: null, fromReturn: false,
        });
        if (isConfirmedStatus(r.status)) {
          confirmedKeyRef.current = chargeId;
          setMsg({ tone: 'green', text: 'Pago ✅ Assinatura ativa — você já pode receber entregas.' });
          await load();
        }
      } else {
        setCharge(r);
        if (isConfirmedStatus(r.status)) {
          setMsg({ tone: 'green', text: 'Assinatura paga! Você já pode receber entregas.' });
          await load();
        }
      }
    } catch (e) {
      const known = paymentErrorMessage(e);
      setMsg(known ? { tone: 'orange', text: known } : { tone: 'red', text: errorMessage(e) });
    }
    setBusy(null);
  };

  // Cancela só a cobrança aguardando (não a assinatura): sai da espera e dá
  // para gerar outra na hora. Se já pagou pelo link, ativa normalmente.
  const cancelCharge = async (id: string, kind: 'recharge' | 'subscription') => {
    setCancelling(true);
    try {
      await apiPost(kind === 'recharge'
        ? `/merchant/recharge/${encodeURIComponent(id)}/cancel`
        : `/courier/me/subscription/payments/${encodeURIComponent(id)}/cancel`, {});
      setWait(null);
      setMsg({
        tone: 'orange',
        text: 'Cobrança cancelada. Você pode gerar outra quando quiser — e se já tinha pago pelo link, sua assinatura ativa normalmente.',
      });
      await load();
    } catch (e) {
      setMsg({ tone: 'red', text: errorMessage(e) });
      void load();
    }
    setCancelling(false);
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
                <a href="#pagar-assinatura" className="mt-3 block">
                  <Button block size="lg">Renovar agora · {brl(sub.price_cents)}/mês</Button>
                </a>
              </Alert>
            )}
            {sub.access_level === 'free' && !sub.blocked && (
              <Alert tone="green" icon={<BadgeCheck className="h-5 w-5 shrink-0" />}>
                <b>Nível Grátis</b>
                <span className="mt-1 block">Você recebe chamados sem mensalidade.</span>
              </Alert>
            )}
            {sub.trial && !sub.blocked && sub.access_level !== 'free' && (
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

            {checkoutReturn.params && checkoutReturn.error && !wait && (
              <div className="mt-4">
                <Alert tone="orange">
                  Você voltou do pagamento, mas não consegui confirmar o retorno agora ({checkoutReturn.error}).
                  Se já pagou, a assinatura é ativada automaticamente pelo webhook — confira o status em instantes.
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => void checkoutReturn.recheck()}>
                    <RefreshCw className="h-4 w-4" /> Verificar de novo
                  </Button>
                </Alert>
              </div>
            )}

            {wait && (
              <div ref={waitRef} className="mt-4 scroll-mt-24">
                <CheckoutWaiting
                  phase={polling.phase}
                  totalCents={wait.totalCents}
                  checkoutUrl={wait.checkoutUrl}
                  expiresAt={wait.expiresAt}
                  captureMethod={wait.captureMethod}
                  receiptUrl={wait.receiptUrl}
                  confirmedDetail={wait.kind === 'subscription'
                    ? 'Sua assinatura está ativa e você já pode receber entregas.'
                    : 'Pagamento confirmado.'}
                  checking={polling.checking}
                  pollError={polling.pollError}
                  onCheckAgain={() => {
                    if (wait.fromReturn) void checkoutReturn.recheck().then(() => polling.checkNow());
                    else polling.checkNow();
                  }}
                  onCancel={() => cancelCharge(wait.key, wait.kind)}
                  cancelling={cancelling}
                />
              </div>
            )}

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
                  <dt className="text-xs text-brand-muted">Renovação</dt>
                  <dd className="mt-0.5 font-bold">
                    {infinitepayMode ? 'Manual, todo mês' : sub.auto_renew ? 'Automática' : 'Manual'}
                  </dd>
                </div>
              </dl>

              <ul className="mt-5 space-y-2 text-sm">
                {BENEFITS.map((b) => (
                  <li key={b} className="flex items-start gap-2.5">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand-orangeSoft text-brand-orange">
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

            {sub.access_level !== 'free' && (
            <Card className="mt-4 p-5">
              <div id="pagar-assinatura" className="scroll-mt-24">
              <h2 className="flex items-center gap-2 font-display text-lg font-extrabold">
                <Wallet className="h-5 w-5 text-brand-orange" />
                {sub.blocked ? 'Regularizar mensalidade' : sub.trial ? 'Assinar agora' : 'Pagar / renovar'}
              </h2>
              <p className="mt-1 text-sm text-brand-muted">
                {brl(sub.price_cents)} por mês, sem comissão por corrida.
                {infinitepayMode ? ' Pague pelo link seguro:' : ' Escolha como pagar:'}
              </p>
              {infinitepayMode ? (
                <InfinitePayNote className="mt-4" />
              ) : (
                <div className="mt-4"><PayMethodPicker value={method} onChange={setMethod} /></div>
              )}
              {paymentsBlocked && (
                <div className="mt-4">
                  <Alert tone="orange">
                    A cobrança da assinatura está desativada ou ainda não configurada no momento.
                    Nenhuma cobrança será feita — tente novamente mais tarde. Se sua assinatura
                    vencer nesse período, fale com a GO Delivery.
                  </Alert>
                </div>
              )}
              <Button block size="lg" className="mt-4" loading={busy === 'pay'}
                disabled={paymentsBlocked} onClick={pay}>
                {infinitepayMode
                  ? `${sub.blocked ? 'Renovar agora' : 'Pagar'} com Pix ou cartão · ${brl(sub.price_cents)}`
                  : `${sub.blocked ? 'Regularizar agora' : 'Pagar'} · ${brl(sub.price_cents)}`}
              </Button>
              </div>
              {charge && <div className="mt-4"><ChargeResult charge={charge} totalCents={sub.price_cents} /></div>}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={load}>
                  <RefreshCw className="h-4 w-4" /> Atualizar status
                </Button>
                {sub.auto_renew && !infinitepayMode && (
                  <Button variant="danger" size="sm" loading={busy === 'cancel'} onClick={cancelAutoRenew}>
                    Cancelar renovação automática
                  </Button>
                )}
              </div>
              <p className="mt-3 flex items-center gap-1.5 text-xs text-brand-muted">
                <CalendarClock className="h-3.5 w-3.5" />
                {infinitepayMode
                  ? 'Sem cobrança automática no cartão: todo mês você paga pelo link (Pix ou cartão à vista). Pague antes do vencimento para não parar de receber entregas — vencida sem renovar, os chamados param.'
                  : sub.auto_renew
                    ? 'Com a renovação automática ativada, a próxima mensalidade é cobrada no vencimento.'
                    : 'Sem renovação automática: pague manualmente antes do vencimento para não parar de receber entregas.'}
              </p>
            </Card>
            )}

            <h2 className="mb-2 mt-6 flex items-center gap-2 font-display text-lg font-extrabold">
              <Receipt className="h-5 w-5 text-brand-orange" /> Histórico de pagamentos
            </h2>
            {sub.payments?.length ? (
              <Card className="divide-y divide-black/5 p-2">
                {paymentsPage.pageItems.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{METHOD_LABEL[p.method] ?? p.method}</p>
                      <p className="text-xs text-brand-muted">
                        {dateTime(p.paid_at ?? p.created_at)}
                        {p.receipt_url && (
                          <> · <a href={p.receipt_url} target="_blank" rel="noopener noreferrer"
                            className="font-semibold text-brand-orange">Comprovante</a></>
                        )}
                        {p.status === 'pending' && (
                          <> · <button type="button" disabled={cancelling}
                            onClick={() => {
                              if (confirm('Cancelar esta cobrança aguardando pagamento? Se já pagou pelo link, sua assinatura ativa normalmente.')) {
                                void cancelCharge(p.id, 'subscription');
                              }
                            }}
                            className="font-bold text-red-600">Cancelar cobrança</button></>
                        )}
                      </p>
                    </div>
                    <Badge tone={isConfirmedStatus(p.status) ? 'green' : p.status === 'pending' ? 'yellow' : 'gray'}>
                      {PAYMENT_STATUS_LABEL[p.status] ?? p.status}
                    </Badge>
                    <p className="font-display font-bold">{brl(p.amount_cents)}</p>
                  </div>
                ))}
              </Card>
            ) : (
              <Card><p className="text-sm text-brand-muted">Nenhum pagamento de mensalidade ainda.</p></Card>
            )}
            <Pagination page={paymentsPage.page} totalPages={paymentsPage.totalPages} total={paymentsPage.total} onPage={paymentsPage.setPage} />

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
