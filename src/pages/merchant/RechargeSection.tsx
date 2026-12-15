import { useCallback, useEffect, useMemo, useState } from 'react';
import { BadgePercent, Check, History, RefreshCw, TriangleAlert, Wallet } from 'lucide-react';
import { ChargeResult, PayMethodPicker } from '@/components/monetization';
import { Alert, Badge, Button, Card, Field, Input, Skeleton } from '@/components/ui';
import { apiGet, apiPost, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import {
  isPaymentsNotConfigured, METHOD_LABEL, parseMoneyToCents, PAYMENTS_NOT_CONFIGURED_MSG,
  PAYMENT_STATUS_LABEL, pctFromBps, quoteCustomRecharge, ridesForBalance,
  type PayMethod, type PaymentCharge, type RechargeOptions, type RechargePackage,
} from '@/lib/monetization';
import { cn } from '@/lib/cn';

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
}

type Selection = { kind: 'package'; pkg: RechargePackage } | { kind: 'custom' };

export interface MerchantWallet {
  balance_cents: number;
  reserved_cents: number;
  available_cents: number;
  last_recharge: RechargeHistoryItem | null;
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection | null>(null);
  const [custom, setCustom] = useState('');
  const [method, setMethod] = useState<PayMethod>('pix');
  const [busy, setBusy] = useState(false);
  const [charge, setCharge] = useState<PaymentCharge | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'orange'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [o, h] = await Promise.all([
        apiGet<RechargeOptionsResponse>('/merchant/recharge/options'),
        apiGet<unknown>('/merchant/recharge/history').catch(() => ({ items: [] })),
      ]);
      setOpts(o);
      onWallet?.({
        balance_cents: o.balance_cents, reserved_cents: o.reserved_cents,
        available_cents: o.available_cents ?? o.balance_cents - o.reserved_cents,
        last_recharge: o.last_recharge ?? null,
      });
      setHistory(unwrapList<RechargeHistoryItem>(h, 'items'));
      setSel((prev) => {
        if (prev) return prev;
        const pkgs = [...(o.packages ?? [])].sort((a, b) => a.sort - b.sort);
        if (!pkgs.length) return { kind: 'custom' };
        // Pré-seleciona o pacote com selo RECOMENDADO, se a API mandar um.
        const recommended = pkgs.find((p) => /recomendado|popular/i.test(p.badge ?? ''));
        return { kind: 'package', pkg: recommended ?? pkgs[0] };
      });
    } catch (e) {
      setError(errorMessage(e));
    }
    setLoading(false);
    // onWallet é estável no pai (useCallback); fora das deps p/ não recarregar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { void load(); }, [load]);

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

  const pay = async () => {
    if (!sel || !quote || customInvalid) return;
    setBusy(true); setMsg(null); setCharge(null);
    try {
      const body = sel.kind === 'package'
        ? { package_id: sel.pkg.id, method }
        : { amount_cents: quote.amount_cents, method };
      const r = await apiPost<PaymentCharge>('/merchant/recharge', body);
      setCharge(r);
      if (['paid', 'confirmed', 'approved'].includes(r.status)) {
        setMsg({ tone: 'green', text: `Recarga confirmada! ${brl(r.credits_cents ?? quote.credits_cents)} de créditos adicionados ao saldo.` });
        await load();
      }
    } catch (e) {
      setMsg(isPaymentsNotConfigured(e)
        ? { tone: 'orange', text: PAYMENTS_NOT_CONFIGURED_MSG }
        : { tone: 'red', text: errorMessage(e) });
    }
    setBusy(false);
  };

  if (loading) return <Skeleton className="mt-6 h-72" />;
  if (error || !opts) {
    return (
      <Card className="mt-6 text-center">
        <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
        <p className="mt-2 font-bold">Não foi possível carregar as recargas</p>
        <p className="mt-1 text-sm text-brand-muted">{error}</p>
        <Button className="mt-4" onClick={load}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
      </Card>
    );
  }

  const packages = [...(opts.packages ?? [])].sort((a, b) => a.sort - b.sort);

  return (
    <section id="recarregar" aria-label="Recarregue sua carteira" className="mt-8 scroll-mt-24">
      <div className="rounded-[2rem] bg-brand-black p-5 text-white md:p-7">
        <h2 className="font-display text-2xl font-extrabold leading-tight">Recarregue sua carteira</h2>
        <p className="mt-1 text-sm text-white/65">
          {opts.fee_enabled
            ? 'Escolha um pacote ou um valor personalizado. A taxa de serviço já está inclusa no valor pago — nada a mais. Quanto mais você recarrega, menos paga em taxas e mais entregas realiza!'
            : 'Escolha um pacote ou um valor personalizado. Sem mensalidade e sem taxa de recarga: o valor inteiro vira saldo.'}
        </p>
        <div className="mt-5 grid grid-cols-3 gap-3">
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <p className="flex items-center gap-1 text-xs text-white/55"><Wallet className="h-3.5 w-3.5" /> Saldo disponível</p>
            <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl">{brl(opts.available_cents ?? opts.balance_cents - opts.reserved_cents)}</p>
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
              <p className="text-[11px] text-white/45">{dateTime(opts.last_recharge.paid_at ?? opts.last_recharge.created_at)}</p>
            )}
          </div>
        </div>
      </div>

      {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="radiogroup" aria-label="Pacotes de créditos">
        {packages.map((p) => {
          const active = sel?.kind === 'package' && sel.pkg.id === p.id;
          return (
            <button key={p.id} type="button" role="radio" aria-checked={active}
              onClick={() => setSel({ kind: 'package', pkg: p })}
              className={cn('relative rounded-3xl border-2 bg-white p-5 text-left shadow-soft transition',
                active ? 'border-brand-orange ring-4 ring-brand-orange/15' : 'border-black/5 hover:border-brand-orange/40')}>
              {p.badge && (
                <span className="absolute -top-3 left-4 max-w-[calc(100%-2rem)] truncate rounded-full bg-go-gradient px-2.5 py-1 text-[11px] font-extrabold uppercase tracking-wide text-white shadow-lift">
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
                <span className="flex justify-between"><span className="text-brand-muted">Saldo que entra</span><span className="font-bold text-emerald-600">{brl(p.credits_cents)}</span></span>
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
                    ? 'bg-orange-50 text-brand-orange' : 'bg-brand-bg text-brand-muted')}>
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
              <dd className="font-bold text-emerald-600">+{brl(quote.credits_cents)}</dd>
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
            <div className="flex justify-between text-xs text-brand-muted">
              <dt>Saldo disponível após a recarga</dt>
              <dd>{brl((opts.available_cents ?? opts.balance_cents - opts.reserved_cents) + quote.credits_cents)}</dd>
            </div>
          </dl>
          <div className="mt-4"><PayMethodPicker value={method} onChange={setMethod} /></div>
          <Button block size="lg" className="mt-4" loading={busy} onClick={pay}>
            Pagar {brl(quote.total_cents)}
          </Button>
          <p className="mt-2 text-center text-xs text-brand-muted">
            Taxa já inclusa: você paga só o valor da recarga, nada a mais. O saldo residual permanece na sua carteira para as próximas corridas — a quantidade pode variar conforme o valor de cada entrega.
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
      {history.length ? (
        <Card className="divide-y divide-black/5 p-2">
          {history.map((h) => (
            <div key={h.id} className="flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">
                  {h.package_name ? `${h.package_name} · ` : ''}+{brl(h.credits_cents)} em créditos
                </p>
                <p className="text-xs text-brand-muted">
                  {dateTime(h.paid_at ?? h.created_at)} · {METHOD_LABEL[h.method] ?? h.method}
                  {h.fee_cents > 0 && ` · taxa ${brl(h.fee_cents)}${h.fee_bps ? ` (${pctFromBps(h.fee_bps)})` : ''}`}
                </p>
              </div>
              <Badge tone={['paid', 'confirmed', 'approved'].includes(h.status) ? 'green' : h.status === 'pending' ? 'yellow' : 'gray'}>
                {PAYMENT_STATUS_LABEL[h.status] ?? h.status}
              </Badge>
              <p className="font-display font-bold">{brl(h.total_cents)}</p>
            </div>
          ))}
        </Card>
      ) : (
        <Card><p className="text-sm text-brand-muted">Nenhuma recarga ainda. Sua primeira recarga aparece aqui.</p></Card>
      )}
    </section>
  );
}
