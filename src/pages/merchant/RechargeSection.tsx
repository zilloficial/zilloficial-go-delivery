import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BadgePercent, Check, History, RefreshCw, TriangleAlert, Wallet } from 'lucide-react';
import {
  ChargeResult, CheckoutWaiting, InfinitePayNote, PayMethodPicker,
  useCheckoutReturn, usePaymentPolling,
} from '@/components/monetization';
import { Alert, Badge, Button, Card, Field, Input, Skeleton } from '@/components/ui';
import { apiGet, apiPost, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import {
  balanceWarning, effectiveRechargeStatus, isConfirmedStatus, METHOD_LABEL, negativeBalanceMessage, parseMoneyToCents, paymentErrorMessage,
  PAYMENT_STATUS_LABEL, pctFromBps, quoteCustomRecharge, ridesForBalance,
  type PayMethod, type PaymentCharge, type RechargeOptions, type RechargePackage,
  type RechargeStatus, type SubscriptionPaymentStatus,
} from '@/lib/monetization';
import { cn } from '@/lib/cn';
import { Pagination, usePagination } from '@/components/Pagination';

interface RechargeOptionsResponse extends RechargeOptions {
  /** Saldo total (inclui o reservado). */
  balance_cents: number;
  reserved_cents: number;
  /** Disponível = total − reservado. */
  available_cents?: number;
  last_recharge: RechargeHistoryItem | null;
}

interface RechargeHistoryItem {
  id: string;
  credits_cents: number;
  fee_cents: number;
  fee_bps?: number;
  total_cents: number;
  method: string;
  status: string;
  created_at: string;
  paid_at?: string | null;
  package_name?: string | null;
  capture_method?: string | null;
  checkout_url?: string | null;
  expires_at?: string | null;
}

type Selection = { kind: 'package'; pkg: RechargePackage } | { kind: 'custom' };

export interface MerchantWallet {
  balance_cents: number;
  reserved_cents: number;
  available_cents: number;
  last_recharge: RechargeHistoryItem | null;
  estimated_rides_left?: number;
  low_balance_warning?: boolean;
  can_call_couriers?: boolean;
  base_fare_cents?: number;
}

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

/**
 * "Recarregue sua carteira" (lojista, sem mensalidade): cards dos pacotes
 * com valor pago em destaque, saldo que entra, taxa inclusa (%) e até X
 * corridas; selos (RECOMENDADO, MELHOR CUSTO-BENEFÍCIO) vêm no `badge` da
 * API. Taxa EMBUTIDA no valor pago — nada a mais; quanto maior a recarga,
 * menor a taxa. Personalizada com cálculo em tempo real.
 */
export function RechargeSection({ onWallet }: { onWallet?: (w: MerchantWallet) => void } = {}) {
  const [opts, setOpts] = useState<RechargeOptionsResponse | null>(null);
  const [history, setHistory] = useState<RechargeHistoryItem[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyPage = usePagination(history);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection | null>(null);
  const [custom, setCustom] = useState('');
  const [method, setMethod] = useState<PayMethod>('pix');
  const [busy, setBusy] = useState(false);
  const [charge, setCharge] = useState<PaymentCharge | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'orange'; text: string } | null>(null);
  const [wait, setWait] = useState<WaitState | null>(null);
  const [waitAvailable, setWaitAvailable] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const waitRef = useRef<HTMLDivElement>(null);
  const confirmedKeyRef = useRef<string | null>(null);
  const terminalKeyRef = useRef<string | null>(null);

  // silent: atualização de fundo (criou/cancelou/confirmou/expirou) sem
  // trocar a seção inteira por esqueleto — era o "zera e some" da tela.
  const load = useCallback(async (silent = false) => {
    if (!silent) { setLoading(true); setError(null); }
    try {
      const [o, h] = await Promise.all([
        apiGet<RechargeOptionsResponse>('/merchant/recharge/options'),
        apiGet<unknown>('/merchant/recharge/history')
          .then((items) => { setHistoryError(null); return items; })
          .catch((e) => { setHistoryError(errorMessage(e)); return null; }),
      ]);
      setOpts(o);
      onWallet?.({
        balance_cents: o.balance_cents, reserved_cents: o.reserved_cents,
        available_cents: o.available_cents ?? o.balance_cents - o.reserved_cents,
        last_recharge: o.last_recharge ?? null,
        estimated_rides_left: o.estimated_rides_left,
        low_balance_warning: o.low_balance_warning,
        can_call_couriers: o.can_call_couriers,
        base_fare_cents: o.base_fare_cents,
      });
      // Falha no histórico mantém a lista anterior (nunca zera em silêncio).
      if (h != null) setHistory(unwrapList<RechargeHistoryItem>(h, 'items'));
      setSel((prev) => {
        if (prev) return prev;
        const pkgs = [...(o.packages ?? [])].sort((a, b) => a.sort - b.sort);
        if (!pkgs.length) return { kind: 'custom' };
        // Pré-seleciona o pacote com selo RECOMENDADO, se a API mandar um.
        const recommended = pkgs.find((p) => /recomendado|popular/i.test(p.badge ?? ''));
        return { kind: 'package', pkg: recommended ?? pkgs[0] };
      });
    } catch (e) {
      if (!silent) setError(errorMessage(e));
    }
    if (!silent) setLoading(false);
    // onWallet é estável no pai (useCallback); fora das deps p/ não recarregar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Espera InfinitePay: polling do status até o webhook confirmar ("Pago ✅"
  // sem recarregar a página; saldo/histórico atualizam via load()).
  const polling = usePaymentPolling({
    pollKey: wait?.key ?? null,
    initialStatus: wait?.initialStatus,
    expiresAt: wait?.expiresAt,
    fetchStatus: async () => {
      if (!wait) throw new Error('sem cobrança em espera');
      if (wait.kind === 'subscription') {
        const s = await apiGet<SubscriptionPaymentStatus>(
          `/courier/me/subscription/payments/${encodeURIComponent(wait.key)}`);
        return {
          status: s.status, expires_at: s.expires_at, checkout_url: s.checkout_url,
          capture_method: s.capture_method, total_cents: s.amount_cents,
          available_cents: null as number | null,
        };
      }
      const s = await apiGet<RechargeStatus>(`/merchant/recharge/${encodeURIComponent(wait.key)}`);
      return {
        status: s.status, expires_at: s.expires_at, checkout_url: s.checkout_url,
        capture_method: s.capture_method, total_cents: s.total_cents,
        available_cents: s.available_cents as number | null,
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
      if (s.available_cents != null) setWaitAvailable(s.available_cents);
      if (isConfirmedStatus(s.status) && wait && confirmedKeyRef.current !== wait.key) {
        confirmedKeyRef.current = wait.key;
        setMsg({
          tone: 'green',
          text: wait.kind === 'subscription'
            ? 'Pago ✅ Assinatura confirmada.'
            : 'Pago ✅ Recarga confirmada e saldo atualizado.',
        });
        void load(true);
      } else if (wait && ['cancelled', 'expired', 'failed'].includes(s.status)
        && terminalKeyRef.current !== wait.key) {
        terminalKeyRef.current = wait.key;
        void load(true);
      }
    },
  });

  // Retorno do checkout (redirect_url): repassa os params uma vez ao
  // servidor e, se ainda pendente, entra na mesma tela de espera.
  const checkoutReturn = useCheckoutReturn((r, p) => {
    setWait({
      key: p.order_nsu,
      kind: r.kind === 'subscription' ? 'subscription' : 'recharge',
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
      setMsg({ tone: 'green', text: 'Pago ✅ Pagamento confirmado e saldo atualizado.' });
      void load(true);
    }
  });

  useEffect(() => {
    if (wait) waitRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [wait?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const customCents = parseMoneyToCents(custom);
  const quote = useMemo(() => {
    if (!opts || !sel) return null;
    if (sel.kind === 'package') {
      const p = sel.pkg;
      return {
        amount_cents: p.amount_cents,
        credits_cents: p.credits_cents,
        fee_bps: opts.fee_enabled ? p.fee_bps : 0,
        fee_cents: opts.fee_enabled ? p.fee_cents : 0,
        total_cents: p.amount_cents,
      };
    }
    if (customCents == null) return null;
    return quoteCustomRecharge(customCents, opts.tiers ?? [], opts.fee_enabled);
  }, [opts, sel, customCents]);

  const customInvalid = sel?.kind === 'custom' && opts != null && (
    customCents == null || customCents < opts.custom_min_cents || customCents > opts.custom_max_cents
  );

  const infinitepay = opts?.infinitepay;
  const infinitepayMode = opts?.provider === 'infinitepay' && !!infinitepay;
  const paymentsBlocked = !!infinitepay && (!infinitepay.configured || !infinitepay.enabled);

  const pay = async () => {
    if (!sel || !quote || customInvalid || paymentsBlocked) return;
    setBusy(true); setMsg(null); setCharge(null); setWait(null); setWaitAvailable(null);
    try {
      // InfinitePay: sem `method` — Pix e cartão são oferecidos no checkout.
      const body = sel.kind === 'package'
        ? { package_id: sel.pkg.id, ...(infinitepayMode ? {} : { method }) }
        : { amount_cents: quote.amount_cents, ...(infinitepayMode ? {} : { method }) };
      const r = await apiPost<PaymentCharge>('/merchant/recharge', body);
      const chargeId = r.recharge_id ?? r.payment_id;
      if (r.checkout_url && chargeId && !r.pix_copy_paste) {
        // Não abre sozinho (popup/PWA): a tela de espera fica aqui e o botão
        // "Pagar com Pix ou cartão" abre o checkout em nova aba.
        setWait({
          key: chargeId, kind: 'recharge', initialStatus: r.status,
          checkoutUrl: r.checkout_url, expiresAt: r.expires_at ?? null,
          totalCents: r.total_cents ?? quote.total_cents,
          captureMethod: r.capture_method ?? null, receiptUrl: null, fromReturn: false,
        });
        if (!isConfirmedStatus(r.status)) void load(true);
        if (isConfirmedStatus(r.status)) {
          confirmedKeyRef.current = chargeId;
          setMsg({ tone: 'green', text: `Pago ✅ Recarga confirmada! ${brl(r.credits_cents ?? quote.credits_cents)} de créditos adicionados ao saldo.` });
          await load(true);
        }
      } else {
        setCharge(r);
        if (isConfirmedStatus(r.status)) {
          setMsg({ tone: 'green', text: `Recarga confirmada! ${brl(r.credits_cents ?? quote.credits_cents)} de créditos adicionados ao saldo.` });
          await load(true);
        } else {
          // Aguardando confirmação já aparece no histórico (pagar/cancelar).
          void load(true);
        }
      }
    } catch (e) {
      const known = paymentErrorMessage(e);
      setMsg(known ? { tone: 'orange', text: known } : { tone: 'red', text: errorMessage(e) });
    }
    setBusy(false);
  };

  // Cancela a cobrança aguardando: sai da espera e dá para gerar outra na
  // hora. Se já tiver pago pelo link, o servidor recusa (já paga) ou o
  // webhook credita mesmo assim — dinheiro que entrou nunca se perde.
  const cancelCharge = async (id: string, kind: 'recharge' | 'subscription') => {
    setCancelling(true);
    try {
      await apiPost(kind === 'subscription'
        ? `/courier/me/subscription/payments/${encodeURIComponent(id)}/cancel`
        : `/merchant/recharge/${encodeURIComponent(id)}/cancel`, {});
      setWait(null); setWaitAvailable(null);
      setMsg({
        tone: 'orange',
        text: 'Cobrança cancelada. Você pode gerar outra quando quiser — e se já tinha pago pelo link, o valor cai e é creditado normalmente.',
      });
      await load(true);
    } catch (e) {
      setMsg({ tone: 'red', text: errorMessage(e) });
      void load(true);
    }
    setCancelling(false);
  };

  if (loading) return <Skeleton className="mt-6 h-72" />;
  if (error || !opts) {
    return (
      <Card className="mt-6 text-center">
        <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
        <p className="mt-2 font-bold">Não foi possível carregar as recargas</p>
        <p className="mt-1 text-sm text-brand-muted">{error}</p>
        <Button className="mt-4" onClick={() => void load()}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
      </Card>
    );
  }

  const packages = [...(opts.packages ?? [])].sort((a, b) => a.sort - b.sort);
  const availableCents = opts.available_cents ?? opts.balance_cents - opts.reserved_cents;
  const warn = balanceWarning({
    availableCents, baseFareCents: opts.base_fare_cents,
    estimatedRidesLeft: opts.estimated_rides_left,
    lowBalanceWarning: opts.low_balance_warning, canCallCouriers: opts.can_call_couriers,
  });

  return (
    <section id="recarregar" aria-label="Recarregue sua carteira" className="mt-10 scroll-mt-24 md:mt-12">
      <div className="rounded-4xl bg-brand-black p-6 text-white shadow-soft md:p-8">
        <h2 className="font-display text-2xl font-extrabold leading-tight">Recarregue sua carteira</h2>
        <p className="mt-1 text-sm text-white/65">
          {opts.fee_enabled
            ? 'Escolha um pacote ou um valor personalizado. A taxa de serviço já está inclusa no valor pago — nada a mais. Quanto mais você recarrega, menos paga em taxas e mais entregas realiza!'
            : 'Escolha um pacote ou um valor personalizado. Sem mensalidade e sem taxa de recarga: o valor inteiro vira saldo.'}
        </p>
        <div className="mt-5 grid grid-cols-3 gap-3">
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <p className="flex items-center gap-1 text-xs text-white/55"><Wallet className="h-3.5 w-3.5" /> Saldo disponível</p>
            <p className={`mt-1 font-display text-lg font-extrabold sm:text-2xl ${availableCents < 0 ? 'text-red-400' : ''}`}>{brl(availableCents)}</p>
            {availableCents < 0 && (
              <p className="mt-1 text-caption font-bold text-red-400">
                {negativeBalanceMessage(availableCents)}
              </p>
            )}
          </div>
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <p className="text-xs text-white/55">Reservado em entregas</p>
            <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl">{brl(opts.reserved_cents)}</p>
          </div>
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <p className="text-xs text-white/55">Última recarga</p>
            <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl">
              {opts.last_recharge ? brl(opts.last_recharge.credits_cents) : '—'}
            </p>
            {opts.last_recharge && (
              <p className="text-caption text-white/45">
                {dateTime(opts.last_recharge.paid_at ?? opts.last_recharge.created_at)}
                {' · '}{PAYMENT_STATUS_LABEL[effectiveRechargeStatus(opts.last_recharge.status, opts.last_recharge.expires_at)] ?? opts.last_recharge.status}
              </p>
            )}
          </div>
        </div>
      </div>

      {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      {warn.level === 'blocked' && (
        <div className="mt-4">
          <Alert tone="red" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
            <b>{availableCents < 0 ? 'Seu saldo está negativo.' : 'Saldo insuficiente para chamar entregadores.'}</b>{' '}
            Você tem {brl(availableCents)} disponível — recarregue abaixo para voltar a chamar motoboy.
            {availableCents < 0 && <> A recarga desconta o negativo automaticamente.</>}
          </Alert>
        </div>
      )}
      {warn.level === 'low' && (
        <div className="mt-4">
          <Alert tone="orange" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
            <b>Seu saldo está acabando.</b>{' '}
            {warn.ridesLeft != null
              ? <>Faltam ~{warn.ridesLeft} {warn.ridesLeft === 1 ? 'entrega estimada' : 'entregas estimadas'} na tarifa mínima ({brl(availableCents)} disponível). Recarregue para não parar.</>
              : <>Recarregue para não ficar sem saldo e parar de chamar entregadores.</>}
          </Alert>
        </div>
      )}

      {checkoutReturn.params && checkoutReturn.error && !wait && (
        <div className="mt-4">
          <Alert tone="orange">
            Você voltou do pagamento, mas não consegui confirmar o retorno agora ({checkoutReturn.error}).
            Se já pagou, o crédito cai automaticamente pelo webhook — confira o saldo em instantes.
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
            confirmedDetail={wait.kind === 'recharge'
              ? `Saldo disponível agora: ${brl(waitAvailable ?? availableCents)}.`
              : 'Assinatura atualizada.'}
            checking={polling.checking}
            pollError={polling.pollError}
            onCheckAgain={() => {
              // Retorno do checkout: repassa os params de novo antes de consultar.
              if (wait.fromReturn) void checkoutReturn.recheck().then(() => polling.checkNow());
              else polling.checkNow();
            }}
            onCancel={() => cancelCharge(wait.key, wait.kind)}
            cancelling={cancelling}
          />
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="radiogroup" aria-label="Pacotes de créditos">
        {packages.map((p) => {
          const active = sel?.kind === 'package' && sel.pkg.id === p.id;
          return (
            <button key={p.id} type="button" role="radio" aria-checked={active}
              onClick={() => setSel({ kind: 'package', pkg: p })}
              className={cn('relative rounded-3xl border-2 bg-white p-5 text-left shadow-soft transition',
                active ? 'border-brand-orange ring-4 ring-brand-orange/15' : 'border-black/5 hover:border-brand-orange/40')}>
              {p.badge && (
                <span className="absolute -top-3 left-4 max-w-[calc(100%-2rem)] truncate rounded-full bg-go-gradient px-2.5 py-1 text-caption font-extrabold uppercase tracking-wide text-white shadow-lift">
                  {p.badge}
                </span>
              )}
              <span className="flex items-center justify-between gap-2">
                <span className="font-bold">{p.name}</span>
                <span className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-full border-2',
                  active ? 'border-brand-orange bg-brand-orange text-white' : 'border-black/15 text-transparent')}>
                  <Check className="h-3.5 w-3.5" />
                </span>
              </span>
              <span className="mt-3 block text-xs font-bold uppercase tracking-wide text-brand-muted">Você paga</span>
              <span className="block font-display text-3xl font-extrabold text-brand-orange">{brl(p.amount_cents)}</span>
              <span className="mt-3 block space-y-1 text-sm">
                <span className="flex justify-between"><span className="text-brand-muted">Saldo que entra</span><span className="font-bold text-emerald-700">{brl(p.credits_cents)}</span></span>
                {opts.fee_enabled && (
                  <span className="flex justify-between"><span className="text-brand-muted">Taxa inclusa ({pctFromBps(p.fee_bps)})</span><span>{brl(p.fee_cents)}</span></span>
                )}
                <span className="flex justify-between">
                  <span className="text-brand-muted">Na tarifa mínima</span>
                  <span className="font-semibold">até {ridesForBalance(p.credits_cents, opts.base_fare_cents ?? 800)} corridas</span>
                </span>
              </span>
              <span className={cn('mt-4 block rounded-2xl py-2.5 text-center text-sm font-bold',
                active ? 'bg-go-gradient text-white' : 'bg-brand-bg text-brand-black')}>
                {active ? 'Selecionado' : 'Selecionar'}
              </span>
            </button>
          );
        })}

        <button type="button" role="radio" aria-checked={sel?.kind === 'custom'}
          onClick={() => setSel({ kind: 'custom' })}
          className={cn('relative rounded-3xl border-2 bg-white p-5 text-left shadow-soft transition',
            sel?.kind === 'custom' ? 'border-brand-orange ring-4 ring-brand-orange/15' : 'border-dashed border-black/15 hover:border-brand-orange/40')}>
          <span className="flex items-center justify-between gap-2">
            <span className="font-bold">Recarga personalizada</span>
            <span className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-full border-2',
              sel?.kind === 'custom' ? 'border-brand-orange bg-brand-orange text-white' : 'border-black/15 text-transparent')}>
              <Check className="h-3.5 w-3.5" />
            </span>
          </span>
          <span className="mt-2 block text-sm text-brand-muted">
            Você escolhe o valor, a partir de {brl(opts.custom_min_cents)}.
          </span>
          <span className="mt-3 flex items-center gap-1.5 text-sm font-semibold text-brand-orange">
            <BadgePercent className="h-4 w-4" /> Cálculo em tempo real: saldo, taxa e corridas na hora
          </span>
        </button>
      </div>

      {sel?.kind === 'custom' && (
        <Card className="mt-4 p-5">
          <Field label="Quanto você quer recarregar? (taxa já inclusa)"
            hint={`Mínimo ${brl(opts.custom_min_cents)} · máximo ${brl(opts.custom_max_cents)}`}
            error={custom && customInvalid
              ? `Informe um valor entre ${brl(opts.custom_min_cents)} e ${brl(opts.custom_max_cents)}.`
              : null}>
            <div className="relative max-w-sm">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 font-bold text-brand-muted">R$</span>
              <Input inputMode="decimal" placeholder="0,00" value={custom} className="pl-11 font-display text-lg font-bold"
                onChange={(e) => setCustom(e.target.value.replace(/[^\d.,]/g, ''))} />
            </div>
          </Field>
          {opts.fee_enabled && (opts.tiers?.length ?? 0) > 0 && (
            <div className="mt-4 flex flex-wrap gap-2 text-xs">
              {[...opts.tiers].sort((a, b) => a.min_cents - b.min_cents).map((t, i) => (
                <span key={i} className={cn('rounded-full px-2.5 py-1 font-semibold',
                  quote && customCents != null && customCents >= t.min_cents && (t.max_cents == null || customCents <= t.max_cents)
                    ? 'bg-brand-orangeSoft text-brand-orangeDeep' : 'bg-brand-bg text-brand-muted')}>
                  {brl(t.min_cents)}{t.max_cents != null ? `–${brl(t.max_cents)}` : '+'}: {pctFromBps(t.fee_bps)}
                </span>
              ))}
            </div>
          )}
          {/* Cálculo em tempo real enquanto digita */}
          {quote && customCents != null && customCents > 0 && (
            <div aria-live="polite" className="mt-4 grid grid-cols-2 gap-3 rounded-2xl bg-brand-black p-4 text-white sm:grid-cols-4">
              <div>
                <p className="text-xs text-white/55">Você paga</p>
                <p className="font-display text-lg font-extrabold">{brl(quote.total_cents)}</p>
              </div>
              <div>
                <p className="text-xs text-white/55">Saldo que entra</p>
                <p className="font-display text-lg font-extrabold text-emerald-400">{brl(quote.credits_cents)}</p>
              </div>
              <div>
                <p className="text-xs text-white/55">Taxa inclusa</p>
                <p className="font-display text-lg font-extrabold">
                  {opts.fee_enabled ? `${pctFromBps(quote.fee_bps)} · ${brl(quote.fee_cents)}` : 'Sem taxa'}
                </p>
              </div>
              <div>
                <p className="text-xs text-white/55">Na tarifa mínima</p>
                <p className="font-display text-lg font-extrabold">
                  até {ridesForBalance(quote.credits_cents, opts.base_fare_cents ?? 800)} corridas
                </p>
              </div>
            </div>
          )}
        </Card>
      )}

      {quote && !customInvalid && (
        <Card className="mt-4 p-5">
          <h3 className="font-display text-lg font-extrabold">Resumo do pagamento</h3>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-brand-muted">Saldo que entra na carteira</dt>
              <dd className="font-bold text-emerald-700">+{brl(quote.credits_cents)}</dd>
            </div>
            {opts.fee_enabled && (
              <div className="flex justify-between">
                <dt className="text-brand-muted">Taxa de serviço inclusa ({pctFromBps(quote.fee_bps)})</dt>
                <dd>{brl(quote.fee_cents)}</dd>
              </div>
            )}
            <div className="flex justify-between text-xs text-brand-muted">
              <dt>Estimativa na tarifa mínima</dt>
              <dd>até {ridesForBalance(quote.credits_cents, opts.base_fare_cents ?? 800)} corridas</dd>
            </div>
            <div className="flex justify-between border-t border-black/5 pt-2 text-base">
              <dt className="font-bold">Total a pagar</dt>
              <dd className="font-display font-extrabold">{brl(quote.total_cents)}</dd>
            </div>
            {availableCents < 0 && (
              <>
                <div className="flex justify-between text-sm">
                  <dt className="text-brand-muted">Saldo negativo atual</dt>
                  <dd className="font-bold text-red-600">{brl(availableCents)}</dd>
                </div>
                <div className="flex justify-between text-sm">
                  <dt className="text-brand-muted">Abatimento automático do negativo</dt>
                  <dd className="font-bold text-red-600">−{brl(Math.min(-availableCents, quote.credits_cents))}</dd>
                </div>
              </>
            )}
            <div className="flex justify-between border-t border-black/5 pt-2 text-sm">
              <dt className="font-bold">Saldo final após a recarga</dt>
              <dd className="font-display font-extrabold">{brl(availableCents + quote.credits_cents)}</dd>
            </div>
          </dl>
          {infinitepayMode ? (
            <InfinitePayNote className="mt-4" />
          ) : (
            <div className="mt-4"><PayMethodPicker value={method} onChange={setMethod} /></div>
          )}
          {paymentsBlocked && (
            <div className="mt-4">
              <Alert tone="orange">
                {infinitepay && !infinitepay.configured
                  ? 'Os pagamentos via InfinitePay ainda não estão configurados no servidor. Nenhuma cobrança será feita — tente novamente quando a GO Delivery ativar.'
                  : 'As recargas via InfinitePay estão desativadas no momento. Nenhuma cobrança será feita — tente novamente mais tarde.'}
              </Alert>
            </div>
          )}
          <Button block size="lg" className="mt-4" loading={busy} disabled={paymentsBlocked} onClick={pay}>
            {infinitepayMode ? `Pagar com Pix ou cartão · ${brl(quote.total_cents)}` : `Pagar ${brl(quote.total_cents)}`}
          </Button>
          <p className="mt-2 text-center text-xs text-brand-muted">
            Taxa já inclusa: você paga só o valor da recarga, nada a mais. O saldo residual permanece na sua carteira para as próximas corridas — a quantidade pode variar conforme o valor de cada entrega.
            {infinitepayMode && ' No Pix não há taxa da InfinitePay; no cartão, as condições aparecem na página de pagamento.'}
          </p>
          {charge && <div className="mt-4"><ChargeResult charge={charge} totalCents={quote.total_cents} /></div>}
        </Card>
      )}
      {charge && (!quote || customInvalid) && (
        <div className="mt-4"><ChargeResult charge={charge} /></div>
      )}

      <h3 className="mb-2 mt-8 flex items-center gap-2 font-display text-lg font-extrabold">
        <History className="h-5 w-5 text-brand-orange" /> Histórico de recargas
      </h3>
      {historyError && (
        <div className="mb-3"><Alert tone="orange">
          Não consegui atualizar o histórico agora ({historyError}). Mostrando a última lista carregada.
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load(true)}>
            <RefreshCw className="h-4 w-4" /> Tentar novamente
          </Button>
        </Alert></div>
      )}
      {history.length ? (
        <Card className="divide-y divide-black/5 p-2">
          {historyPage.pageItems.map((h) => { const status = effectiveRechargeStatus(h.status, h.expires_at); return (
            <div key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
              <div className="min-w-[55%] flex-1">
                <p className="font-semibold">
                  {h.package_name ? `${h.package_name} · ` : ''}+{brl(h.credits_cents)} em créditos
                </p>
                <p className="text-xs text-brand-muted">
                  {dateTime(h.paid_at ?? h.created_at)} · {METHOD_LABEL[h.capture_method ?? h.method] ?? h.capture_method ?? h.method}
                  {h.fee_cents > 0 && ` · taxa ${brl(h.fee_cents)}${h.fee_bps ? ` (${pctFromBps(h.fee_bps)})` : ''}`}
                  {h.checkout_url && status === 'pending' && (
                    <> · <a href={h.checkout_url} target="_blank" rel="noopener noreferrer"
                      className="font-bold text-brand-orange">Pagar com Pix ou cartão</a></>
                  )}
                  {status === 'pending' && (
                    <> · <button type="button" disabled={cancelling}
                      onClick={() => {
                        if (confirm('Cancelar esta cobrança aguardando pagamento? Se já pagou pelo link, o valor cai e é creditado normalmente.')) {
                          void cancelCharge(h.id, 'recharge');
                        }
                      }}
                      className="font-bold text-red-600">Cancelar cobrança</button></>
                  )}
                </p>
              </div>
              <Badge tone={isConfirmedStatus(status) ? 'green' : status === 'pending' ? 'yellow' : 'gray'}>
                {PAYMENT_STATUS_LABEL[status] ?? status}
              </Badge>
              <p className="font-display font-bold">{brl(h.total_cents)}</p>
            </div>
          ); })}
        </Card>
      ) : (
        <Card><p className="text-sm text-brand-muted">Nenhuma recarga ainda. Sua primeira recarga aparece aqui.</p></Card>
      )}
      <Pagination page={historyPage.page} totalPages={historyPage.totalPages} total={historyPage.total} onPage={historyPage.setPage} />
    </section>
  );
}
