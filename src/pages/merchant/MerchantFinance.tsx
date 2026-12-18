import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft, ArrowUpRight, FileDown, FileSpreadsheet, History, Plus, Receipt, RotateCcw, Wallet,
} from 'lucide-react';
import { BottomNav, merchantNav, Page } from '@/components/layout';
import { CourierHero as GoHero } from '@/pages/courier/ui';
import { EmptyState } from '@/components/brand';
import { AnimatedMoney, EyeToggle, HIDDEN_MONEY, HIDDEN_VALUE, useHiddenValues } from '@/components/animated-money';
import { Badge, Button, Chips, Field, Input, Skeleton } from '@/components/ui';
import { apiGet, unwrapList } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { useCapabilities } from '@/hooks/useCapabilities';
import { brl, dateTime } from '@/lib/format';
import { downloadCSV, downloadPDF } from '@/lib/export';
import {
  classifyCreditTx, CREDIT_TX_LABEL, WALLET_FILTERS, type WalletEntryKind,
} from '@/lib/wallet';
import { RechargeSection, type MerchantWallet } from './RechargeSection';
import { effectiveRechargeStatus, PAYMENT_STATUS_LABEL } from '@/lib/monetization';
import { Pagination, usePagination } from '@/components/Pagination';

interface PaymentRow {
  id: string; created_at: string; confirmed_at: string | null; amount_cents: number; method: string; status: string;
  receipt_url: string | null; invoice_url: string | null; environment: string; deliveries: { code: string; recipient_name: string; dropoff_district: string } | null;
}
type Period = 'today' | 'week' | 'month' | 'custom';
interface CreditTx { id: string; kind: string; amount_cents: number; balance_after_cents: number; description: string | null; delivery_code: string | null; created_at: string }
interface CreditsResponse {
  /** Saldo total (inclui o reservado); disponível = total − reservado. */
  balance_cents: number;
  reserved_cents?: number;
  available_cents?: number;
  transactions: CreditTx[];
}

const STATUS: Record<string, { label: string; tone: 'green' | 'yellow' | 'red' | 'gray' }> = {
  confirmed: { label: 'Pago', tone: 'green' }, pending: { label: 'Pendente', tone: 'yellow' }, failed: { label: 'Recusado', tone: 'red' },
  refund_requested: { label: 'Estorno solicitado', tone: 'yellow' }, refunded: { label: 'Estornado', tone: 'gray' }, cancelled: { label: 'Cancelado', tone: 'gray' },
};

function range(p: Period, from: string, to: string): [Date, Date] {
  const now = new Date(); const start = new Date(now); start.setHours(0, 0, 0, 0);
  if (p === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  if (p === 'month') start.setDate(1);
  if (p === 'custom') return [new Date(from + 'T00:00:00'), new Date(to + 'T23:59:59')];
  return [start, now];
}

const ENTRY_ICON: Record<WalletEntryKind, typeof ArrowDownLeft> = {
  recharge: ArrowDownLeft, delivery: ArrowUpRight, refund: RotateCcw, other: History,
};

/**
 * Minha Carteira do lojista: saldo disponível/reservado, última recarga,
 * botão recarregar, extrato (recargas, débitos de corrida, estornos),
 * recarga de pacotes/personalizada e histórico de pagamentos.
 * Fontes: GET /merchant/credits (saldo + extrato), GET
 * /merchant/recharge/options (reservado + última recarga, via
 * RechargeSection) e GET /merchant/payments.
 */
export default function MerchantFinance() {
  const { hidden, toggleHidden } = useHiddenValues('go-merchant-wallet-hidden');
  const money = (cents: number | null | undefined) => (hidden ? HIDDEN_MONEY : brl(cents));
  const { profile } = useAuth();
  const { caps } = useCapabilities();
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [credits, setCredits] = useState<CreditsResponse | null>(null);
  const [wallet, setWallet] = useState<MerchantWallet | null>(null);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<Period>('month');
  const [entryFilter, setEntryFilter] = useState<WalletEntryKind | 'all'>('all');
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [to, setTo] = useState(today);

  const onWallet = useCallback((w: MerchantWallet) => setWallet(w), []);

  // Atalho "Recarregar" (home/sheet) chega em #recarregar: rola até a seção.
  useEffect(() => {
    if (window.location.hash !== '#recarregar') return;
    const t = setTimeout(() => {
      document.getElementById('recarregar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 350);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!profile) return;
    apiGet<CreditsResponse>('/merchant/credits')
      .then(setCredits).catch(() => setCredits(null));
    apiGet<unknown>('/merchant/payments')
      .then((data) => { setRows(unwrapList<PaymentRow>(data, 'payments')); setLoading(false); })
      .catch(() => setLoading(false));
  }, [profile]);

  const spent = (a: Date, b: Date) => rows.filter((r) => r.status === 'confirmed' && new Date(r.confirmed_at ?? r.created_at) >= a && new Date(r.confirmed_at ?? r.created_at) <= b)
    .reduce((s, r) => s + r.amount_cents, 0);
  const totals = useMemo(() => ({
    today: spent(...range('today', from, to)), week: spent(...range('week', from, to)), month: spent(...range('month', from, to)),
  }), [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const [a, b] = range(period, from, to);
  const list = rows.filter((r) => new Date(r.created_at) >= a && new Date(r.created_at) <= b);
  const listTotal = list.filter((r) => r.status === 'confirmed').reduce((s, r) => s + r.amount_cents, 0);

  const exportRows = list.map((r) => [dateTime(r.created_at), r.deliveries?.code ?? '', r.deliveries?.recipient_name ?? '', r.deliveries?.dropoff_district ?? '',
    r.method === 'pix' ? 'Pix' : r.method === 'app_credits' ? 'Créditos do app' : 'Cartão', STATUS[r.status]?.label ?? r.status, (r.amount_cents / 100).toFixed(2).replace('.', ',')]);
  const header = ['Data', 'Entrega', 'Destinatário', 'Bairro', 'Forma', 'Status', 'Valor (R$)'];
  const label = `${a.toLocaleDateString('pt-BR')} a ${b.toLocaleDateString('pt-BR')}`;

  const reserved = wallet?.reserved_cents ?? credits?.reserved_cents;
  const balance = wallet?.available_cents ?? credits?.available_cents
    ?? (credits ? credits.balance_cents - (credits.reserved_cents ?? 0) : undefined);
  const totalBalance = wallet?.balance_cents ?? credits?.balance_cents;
  const lastRecharge = wallet?.last_recharge ?? null;
  const entries = (credits?.transactions ?? [])
    .map((t) => ({ ...t, entry: classifyCreditTx(t.kind, t.description) }))
    .filter((t) => entryFilter === 'all' || t.entry === entryFilter);
  const entriesPage = usePagination(entries, [entryFilter]);
  const paymentsPage = usePagination(list, [period, from, to]);

  const scrollToRecharge = () =>
    document.getElementById('recarregar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="min-h-dvh bg-white">
      <GoHero wide title="Minha Carteira" subtitle={caps && !caps.payments ? 'Pagamentos ainda não configurados' : caps?.payments_environment === 'sandbox' ? 'Ambiente de testes (sandbox)' : 'Saldo, recargas e extrato das suas entregas'} />
      <Page wide className="pt-6 md:pt-8">
        {/* Saldo / reservado / última recarga / recarregar */}
        <section aria-label="Resumo da carteira" className="rounded-4xl bg-brand-black p-6 text-white shadow-soft md:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="grid h-12 w-12 place-items-center rounded-2xl bg-go-gradient"><Wallet className="h-6 w-6" /></div>
              <div>
                <p className="flex items-center gap-1 text-sm text-white/60">Saldo disponível<EyeToggle hidden={hidden} onToggle={toggleHidden} className="-my-2 bg-white/10 text-white" /></p>
                <p className={`font-display text-4xl font-extrabold leading-none ${balance != null && balance < 0 ? 'text-red-400' : ''}`}>{balance != null ? <AnimatedMoney cents={balance} hidden={hidden} /> : '—'}</p>
                {balance != null && balance < 0 && (
                  <p className="mt-2 text-sm font-bold text-red-400">
                    Saldo negativo — recarregue para voltar a chamar motoboy. A recarga cobre o negativo primeiro.
                  </p>
                )}
                <p className="mt-2 text-xs leading-relaxed text-white/50">
                  Use o saldo para chamar entregadores sem Pix ou cartão.
                  {totalBalance != null && reserved ? <> Saldo total: {money(totalBalance)}.</> : null}
                </p>
              </div>
            </div>
            <Button size="lg" onClick={scrollToRecharge}>
              <Plus className="h-5 w-5" /> Recarregar carteira
            </Button>
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
            <div className="rounded-2xl bg-white/[0.06] p-4">
              <p className="text-xs text-white/55">Reservado em entregas</p>
              <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl">{reserved != null ? <AnimatedMoney cents={reserved} hidden={hidden} /> : '—'}</p>
              <p className="text-caption text-white/45">Corridas em andamento</p>
            </div>
            <div className="rounded-2xl bg-white/[0.06] p-4">
              <p className="text-xs text-white/55">Última recarga</p>
              <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl">
                {lastRecharge
                  ? <AnimatedMoney cents={lastRecharge.credits_cents} hidden={hidden}
                      prefix={['paid', 'confirmed', 'approved', 'credited'].includes(lastRecharge.status) ? '+' : ''} />
                  : '—'}
              </p>
              <p className="text-caption text-white/45">
                {lastRecharge
                  ? `${dateTime(lastRecharge.paid_at ?? lastRecharge.created_at)} · ${PAYMENT_STATUS_LABEL[effectiveRechargeStatus(lastRecharge.status, lastRecharge.expires_at)] ?? lastRecharge.status}`
                  : 'Nenhuma recarga ainda'}
              </p>
            </div>
            <div className="rounded-2xl bg-white/[0.06] p-4">
              <p className="text-xs text-white/55">Gasto hoje</p>
              <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl"><AnimatedMoney cents={totals.today} hidden={hidden} /></p>
            </div>
            <div className="rounded-2xl bg-white/[0.06] p-4">
              <p className="text-xs text-white/55">Gasto no mês</p>
              <p className="mt-1 font-display text-lg font-extrabold sm:text-2xl"><AnimatedMoney cents={totals.month} hidden={hidden} /></p>
              <p className="text-caption text-white/45">Semana: {money(totals.week)}</p>
            </div>
          </div>
        </section>

        <RechargeSection onWallet={onWallet} />

        {/* Extrato da carteira */}
        <h2 className="mb-3 mt-10 flex items-center gap-2 font-display text-lg font-extrabold md:mt-12">
          <History className="h-5 w-5 text-brand-orange" /> Extrato da carteira
        </h2>
        <div className="no-scrollbar overflow-x-auto">
          <Chips value={entryFilter} onChange={setEntryFilter} options={WALLET_FILTERS} />
        </div>
        {entries.length ? (
          <div className="card mt-4 divide-y divide-black/5 p-2 md:p-3">
            {entriesPage.pageItems.map((t) => {
              const Icon = ENTRY_ICON[t.entry];
              return (
                <div key={t.id} className="flex items-center gap-3 p-3">
                  <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${
                    t.amount_cents >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-brand-orangeSoft text-brand-orangeDeep'}`}>
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">
                      {t.description || CREDIT_TX_LABEL[t.kind] || t.kind}{t.delivery_code ? ` · ${t.delivery_code}` : ''}
                    </p>
                    <p className="text-xs text-brand-muted">{dateTime(t.created_at)} · saldo após: {money(t.balance_after_cents)}</p>
                  </div>
                  <p className={`font-display font-bold ${t.amount_cents >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                    {hidden ? HIDDEN_VALUE : `${t.amount_cents >= 0 ? '+' : '−'}${brl(Math.abs(t.amount_cents))}`}
                  </p>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="card mt-4 p-6">
            <p className="text-sm text-brand-muted">
              {entryFilter === 'all'
                ? 'Nenhuma movimentação ainda. Recargas, débitos de corrida e estornos aparecem aqui.'
                : 'Nenhuma movimentação desse tipo ainda.'}
            </p>
          </div>
        )}
        <Pagination page={entriesPage.page} totalPages={entriesPage.totalPages} total={entriesPage.total} onPage={entriesPage.setPage} />

        {/* Histórico de pagamentos */}
        <h2 className="mb-3 mt-10 font-display text-lg font-extrabold md:mt-12">Histórico de pagamentos</h2>
        <div className="no-scrollbar overflow-x-auto">
          <Chips value={period} onChange={setPeriod} options={[{ value: 'today', label: 'Hoje' }, { value: 'week', label: 'Semana' }, { value: 'month', label: 'Mês' }, { value: 'custom', label: 'Período' }]} />
        </div>
        {period === 'custom' && (
          <div className="mt-3 grid max-w-xl grid-cols-2 gap-3">
            <Field label="De"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Até"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        )}
        <div className="mt-5 flex gap-2">
          <Button variant="outline" size="sm" disabled={!list.length} onClick={() => downloadCSV(`go-delivery-${from}-${to}.csv`, header, exportRows)}><FileSpreadsheet className="h-4 w-4" />CSV</Button>
          <Button variant="outline" size="sm" disabled={!list.length} onClick={() => downloadPDF(`go-delivery-${period}.pdf`, 'Relatório de entregas', label, header, exportRows, `Total pago: ${brl(listTotal)}`)}><FileDown className="h-4 w-4" />PDF</Button>
        </div>
        {loading ? <Skeleton className="mt-5 h-40" /> : list.length === 0 ? <EmptyState art="cupom" title="Sem pagamentos no período" text="Troque o período acima ou chame um motoboy — os pagamentos aparecem aqui." /> : (
          <div className="card mt-5 divide-y divide-black/5 p-2 md:p-3">
            {paymentsPage.pageItems.map((r) => (
              <div key={r.id} className="flex items-center gap-3 p-3">
                <div className="grid h-11 w-11 place-items-center rounded-2xl bg-brand-bg"><Receipt className="h-5 w-5 text-brand-muted" /></div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{r.deliveries?.code} · {r.deliveries?.recipient_name}</p>
                  <p className="text-xs text-brand-muted">{dateTime(r.created_at)} · {r.method === 'pix' ? 'Pix' : r.method === 'app_credits' ? 'Créditos do app' : 'Cartão'}</p>
                  <div className="mt-1 flex items-center gap-2">
                    <Badge tone={STATUS[r.status]?.tone ?? 'gray'}>{STATUS[r.status]?.label ?? r.status}</Badge>
                    {r.receipt_url && <a href={r.receipt_url} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-brand-orange">Comprovante</a>}
                  </div>
                </div>
                <p className="font-display font-bold">{hidden ? HIDDEN_VALUE : brl(r.amount_cents)}</p>
              </div>
            ))}
          </div>
        )}
        {!loading && <Pagination page={paymentsPage.page} totalPages={paymentsPage.totalPages} total={paymentsPage.total} onPage={paymentsPage.setPage} />}
      </Page>
      <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}
