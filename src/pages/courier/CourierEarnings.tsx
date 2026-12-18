import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import {
  ArrowDownLeft, ArrowUpRight, Bike, CalendarClock, ChevronLeft, ChevronRight, Clock,
  Landmark, Package, PiggyBank, QrCode, ReceiptText, Star,
} from 'lucide-react';
import { Avatar, BottomNav, courierAction, courierNav, NotificationBell, Page } from '@/components/layout';
import { fmtDuration } from './ui';
import { SubscriptionCard } from './SubscriptionCard';
import { EmptyState } from '@/components/brand';
import { AnimatedMoney, AnimatedNumber, EyeToggle, useHiddenValues } from '@/components/animated-money';
import { Alert, Badge, Button, Field, Input, Skeleton } from '@/components/ui';
import { errorMessage } from '@/lib/errors';
import { maskCPF } from '@/lib/format';
import { apiGet, apiPost } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { fetchTodayStats, useCourier, type TodayStats } from '@/hooks/useCourier';
import { useSignedUrl } from '@/lib/storage';
import { brl, dateTime, onlyDigits } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Pagination, usePagination } from '@/components/Pagination';

interface Tx {
  id: string; kind: string; amount_cents: number; created_at: string; description: string | null;
  delivery_code?: string | null; store_name?: string | null; dropoff_district?: string | null; dropoff_city?: string | null;
}
interface Payout { id: string; period_start: string; period_end: string; amount_cents: number; status: string; created_at: string; error: string | null }
type Range = '7d' | '30d' | '12w';
type HistoryPeriod = 'week' | 'month' | 'quarter' | 'year';
interface PayoutSummary {
  close_weekday_label: string; next_close_at: string; cycle_start_at: string;
  wallet_cents: number; due_cents: number; accumulating_cents: number;
  accumulating_deliveries: number; total_cents: number;
  due_payouts: { id: string; amount_cents: number; deliveries_count: number; period_start: string; period_end: string }[];
}
interface WooviView {
  enabled: boolean; key_configured: boolean; status: string | null;
  recharge_provider?: 'infinitepay' | 'woovi';
  semana_cents: number; disponivel_cents: number; pago_cents: number;
  next_close_at: string; withdraw_mode: 'weekly' | 'anytime' | 'both';
  withdraw_min_cents: number; withdraw_fee_policy: string;
  withdraw_fee_cents: number; saque_status: string | null;
  saque_amount_cents: number | null; pix_mascarada: string | null;
  ultimos_saques: {
    id: string; kind: string; status: string; bruto_cents: number;
    taxa_cents: number | null; liquido_cents: number;
    created_at: string | null; paid_at: string | null;
  }[];
}
interface ManualWithdrawView {
  provider: 'infinitepay' | 'woovi'; min_cents: number; fee_cents: number;
  requestable_cents: number; pending_cents: number;
  requests: { id: string; amount_cents: number; fee_cents: number;
    net_cents: number; status: string;
    requested_at: string | null; decided_at: string | null;
    decision_note: string | null }[];
}
interface HistoryData {
  period: HistoryPeriod; offset: number;
  range: { start_date: string; end_date: string };
  totals: {
    earned_cents: number; bonus_cents: number; total_earned_cents: number;
    deliveries: number; payouts_received_cents: number; payouts_received_count: number;
  };
  items: Tx[];
}
const HISTORY_TABS: { value: HistoryPeriod; label: string }[] = [
  { value: 'week', label: 'Semanal' }, { value: 'month', label: 'Mensal' },
  { value: 'quarter', label: 'Trimestral' }, { value: 'year', label: 'Anual' },
];
const dayBR = (isoDate: string) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

/** Para o motoboy é "carteira" (nunca "subconta"): ativa em destaque, demais estados visíveis. */
const carteiraStatus = (status: string | null): string => {
  if (status === 'ativa') return 'Sua carteira está ATIVA';
  if (status === 'revisao') return 'Sua carteira: em revisão';
  if (status) return `Sua carteira: ${status}`;
  return 'Sua carteira: ainda não criada';
};

const KIND: Record<string, { label: string; sign: 1 | -1 | 0 }> = {
  courier_earning: { label: 'Ganho de entrega', sign: 1 }, earning_release: { label: 'Saldo liberado', sign: 0 },
  payout: { label: 'Repasse via Pix', sign: -1 }, payout_reversal: { label: 'Repasse devolvido', sign: 1 },
  challenge_bonus: { label: 'Bônus de desafio', sign: 1 },
  subscription_charge: { label: 'Mensalidade GO Delivery', sign: -1 },
  subscription_refund: { label: 'Estorno da mensalidade', sign: 1 },
  admin_credit: { label: 'Crédito adicionado pela GO', sign: 1 },
  admin_debit: { label: 'Ajuste de saldo pela GO', sign: -1 },
};

const HIDE_KEY = 'go-earnings-hidden';

/** Chave Pix (CPF) parcialmente oculta: •••.982.247-•• */
function maskPixCpf(key: string) {
  const d = onlyDigits(key);
  if (d.length !== 11) return '•••';
  return `•••.${d.slice(3, 6)}.${d.slice(6, 9)}-••`;
}

export default function CourierEarnings() {
  const { profile } = useAuth();
  const { courier, wallet, reload: reloadCourier } = useCourier();
  const [searchParams] = useSearchParams();
  const avatar = useSignedUrl('avatars', profile?.avatar_path);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState<Range>('7d');
  const [today, setToday] = useState<TodayStats | null>(null);
  const [panel, setPanel] = useState<'saque' | 'pix' | null>(() => (searchParams.get('pix') === '1' ? 'pix' : null));
  const [pixCpf, setPixCpf] = useState('');
  const [activatingPix, setActivatingPix] = useState(false);
  const [pixMsg, setPixMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const activatePix = async () => {
    setActivatingPix(true); setPixMsg(null);
    try {
      await apiPost('/courier/me/pix/activate', { key: pixCpf });
      await reloadCourier();
      setPixMsg({ tone: 'green', text: 'Pix ativo! Seus repasses serão pagos nessa chave.' });
    } catch (e) { setPixMsg({ tone: 'red', text: errorMessage(e) }); }
    setActivatingPix(false);
  };
  const doWithdraw = async () => {
    setWithdrawing(true); setWithdrawMsg(null);
    try {
      const typed = Math.round(Number(withdrawReais.replace(',', '.')) * 100);
      const res = await apiPost<{
        woovi?: WooviView; processed?: number;
        saque_status?: string; saque_erro?: string | null;
      }>(
        '/courier/me/woovi/withdraw',
        Number.isFinite(typed) && typed > 0 ? { amount_cents: typed } : {});
      if (res.woovi) setWoovi(res.woovi);
      if (res.saque_status === 'erro') {
        // Recusa do gateway aparece com o motivo — nunca como sucesso.
        // Fecha a confirmação: o saldo já voltou (view atualizada) e
        // o painel de confirmar mostraria valores velhos/negativos.
        setConfirmingWithdraw(false);
        setWithdrawMsg({
          tone: 'red',
          text: `O saque foi recusado pelo gateway de pagamento${res.saque_erro ? `: ${res.saque_erro}` : ''}. Seu saldo continua na carteira e a equipe GO confere no painel.`,
        });
      } else {
        setConfirmingWithdraw(false);
        setWithdrawMsg({
          tone: 'green',
          text: res.saque_status === 'pago' || res.processed
            ? 'Saque enviado! O Pix cai na sua chave em instantes.'
            : 'Saque solicitado e em processamento. Se demorar, a equipe GO confere para você.',
        });
      }
      void loadEarnings();
    } catch (e) { setWithdrawMsg({ tone: 'red', text: errorMessage(e) }); }
    setWithdrawing(false);
  };
  const [summary, setSummary] = useState<PayoutSummary | null>(null);
  const [woovi, setWoovi] = useState<WooviView | null>(null);
  const [manual, setManual] = useState<ManualWithdrawView | null>(null);
  const [manualReais, setManualReais] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualMsg, setManualMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const doManualWithdraw = async () => {
    setManualBusy(true); setManualMsg(null);
    try {
      const typed = Math.round(Number(manualReais.replace(',', '.')) * 100);
      const res = await apiPost<{ manual_withdraw: ManualWithdrawView }>(
        '/courier/me/manual-withdraw',
        Number.isFinite(typed) && typed > 0 ? { amount_cents: typed } : {});
      setManual(res.manual_withdraw); setManualReais('');
      setManualMsg({ tone: 'green',
        text: 'Saque solicitado! Sua carteira zerou e o valor ficou aguardando: '
          + 'a equipe GO Delivery faz a transferência em até 3 horas. '
          + 'Você é avisado quando cair.' });
      void loadEarnings();
      void reloadCourier();
    } catch (e) { setManualMsg({ tone: 'red', text: errorMessage(e) }); }
    setManualBusy(false);
  };
  const cancelManual = async (id: string) => {
    setManualBusy(true); setManualMsg(null);
    try {
      const res = await apiPost<{ manual_withdraw: ManualWithdrawView }>(
        `/courier/me/manual-withdraw/${id}/cancel`, {});
      setManual(res.manual_withdraw);
      setManualMsg({ tone: 'green', text: 'Solicitação cancelada. O valor voltou ao seu saldo disponível.' });
      void loadEarnings();
      void reloadCourier();
    } catch (e) { setManualMsg({ tone: 'red', text: errorMessage(e) }); }
    setManualBusy(false);
  };
  const [confirmingWithdraw, setConfirmingWithdraw] = useState(false);
  const [withdrawReais, setWithdrawReais] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawMsg, setWithdrawMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [termsAcceptedAt, setTermsAcceptedAt] = useState<string | null>(null);
  const [acceptingTerms, setAcceptingTerms] = useState(false);
  const [histPeriod, setHistPeriod] = useState<HistoryPeriod>('month');
  const [histOffset, setHistOffset] = useState(0);
  const [history, setHistory] = useState<HistoryData | null>(null);
  const [histLoading, setHistLoading] = useState(false);
  const { hidden, toggleHidden } = useHiddenValues(HIDE_KEY);
  const extratoRef = useRef<HTMLDivElement>(null);
  /** Valor em R$ ou •••• quando o olhinho está fechado. */
  const money = (cents: number | null | undefined) => (hidden ? 'R$ ••••' : brl(cents));

  useEffect(() => { fetchTodayStats().then(setToday); }, []);
  const loadEarnings = () => {
    if (!profile) return Promise.resolve();
    return apiGet<{
      transactions: Tx[]; payouts: Payout[]; payout_summary?: PayoutSummary;
      payout_terms_accepted_at?: string | null; woovi_subaccount?: WooviView;
      manual_withdraw?: ManualWithdrawView;
    }>('/courier/me/earnings')
      .then((data) => {
        setTxs(data.transactions ?? []); setPayouts(data.payouts ?? []);
        setSummary(data.payout_summary ?? null);
        setWoovi(data.woovi_subaccount ?? null);
        setManual(data.manual_withdraw ?? null);
        // Saque em 2 toques: valor já vem preenchido com o saldo disponível.
        const w = data.woovi_subaccount;
        if (w && w.disponivel_cents >= w.withdraw_min_cents) {
          setWithdrawReais((cur) => cur || (w.disponivel_cents / 100).toFixed(2).replace('.', ','));
        }
        setTermsAcceptedAt(data.payout_terms_accepted_at ?? null);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };
  useEffect(() => { loadEarnings(); }, [profile]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!profile) return;
    setHistLoading(true);
    apiGet<HistoryData>(`/courier/me/financial-history?period=${histPeriod}&offset=${histOffset}`)
      .then(setHistory).catch(() => setHistory(null))
      .finally(() => setHistLoading(false));
  }, [profile, histPeriod, histOffset]);
  const acceptTerms = async () => {
    setAcceptingTerms(true);
    try {
      const res = await apiPost<{ payout_terms_accepted_at: string | null }>('/courier/me/payout-terms', {});
      setTermsAcceptedAt(res.payout_terms_accepted_at ?? new Date().toISOString());
    } catch { /* mantém pendente; ele pode tentar de novo */ }
    setAcceptingTerms(false);
  };

  const earnings = txs.filter((t) => t.kind === 'courier_earning');
  const sumSince = (d: Date) => earnings.filter((t) => new Date(t.created_at) >= d).reduce((s, t) => s + t.amount_cents, 0);
  const startDay = new Date(); startDay.setHours(0, 0, 0, 0);
  const startWeek = new Date(startDay); startWeek.setDate(startWeek.getDate() - ((startWeek.getDay() + 6) % 7));
  const startMonth = new Date(startDay); startMonth.setDate(1);

  const chart = useMemo(() => {
    const buckets: { label: string; start: Date; end: Date; value: number }[] = [];
    if (range === '12w') {
      for (let i = 11; i >= 0; i--) {
        const s = new Date(startWeek); s.setDate(s.getDate() - i * 7);
        const e = new Date(s); e.setDate(e.getDate() + 7);
        buckets.push({ label: s.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), start: s, end: e, value: 0 });
      }
    } else {
      const n = range === '7d' ? 7 : 30;
      for (let i = n - 1; i >= 0; i--) {
        const s = new Date(startDay); s.setDate(s.getDate() - i);
        const e = new Date(s); e.setDate(e.getDate() + 1);
        buckets.push({ label: s.toLocaleDateString('pt-BR', n === 7 ? { weekday: 'short' } : { day: '2-digit' }), start: s, end: e, value: 0 });
      }
    }
    earnings.forEach((t) => { const d = new Date(t.created_at); const b = buckets.find((x) => d >= x.start && d < x.end); if (b) b.value += t.amount_cents / 100; });
    return buckets;
  }, [earnings, range]); // eslint-disable-line react-hooks/exhaustive-deps

  const weekCount = earnings.filter((t) => new Date(t.created_at) >= startWeek).length;
  const monthCount = earnings.filter((t) => new Date(t.created_at) >= startMonth).length;
  const txsPage = usePagination(txs);
  const payoutsPage = usePagination(payouts);
  const historyPage = usePagination(history?.items ?? [], [histPeriod, histOffset]);
  const firstName = (profile?.full_name ?? '').trim().split(/\s+/)[0] || 'Entregador';

  const quickAction = (label: string, icon: ReactNode, onClick?: () => void, to?: string) => {
    const inner = (<>
      <span className="grid h-14 w-14 place-items-center rounded-full bg-brand-black text-white shadow-lift transition group-active:scale-95">{icon}</span>
      <span className="text-xs font-bold text-brand-black">{label}</span>
    </>);
    const cls = 'group flex flex-col items-center gap-1.5';
    return to
      ? <Link key={label} to={to} className={cls}>{inner}</Link>
      : <button key={label} type="button" onClick={onClick} className={cls}>{inner}</button>;
  };

  const darkStat = (label: string, value: ReactNode, icon: ReactNode) => (
    <div className="min-w-0 rounded-3xl border border-white/10 bg-white/[0.04] p-3 sm:p-4">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-white/50">{icon}{label}</p>
      <p className="mt-1 truncate font-display text-lg font-extrabold text-white">{value}</p>
    </div>
  );

  return (
    <div className="min-h-dvh overflow-x-clip bg-brand-black text-white">
      <Page className="safe-top [--safe-top-pad:1.25rem]">
        {/* Card de saldo — estilo bancário, identidade GO */}
        <section className="relative overflow-hidden rounded-4xl bg-go-gradient p-5 text-brand-black shadow-lift md:p-7">
          <div aria-hidden className="absolute -right-12 -top-16 h-48 w-48 rounded-full bg-white/25 blur-2xl" />
          <div aria-hidden className="absolute -bottom-20 -left-10 h-44 w-44 rounded-full bg-black/10 blur-2xl" />
          <div className="relative flex items-center gap-3">
            <Avatar url={avatar} name={profile?.full_name} size={46} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-base font-extrabold leading-tight">{profile?.full_name ?? firstName}</p>
              <p className="text-xs font-semibold text-black/70">Conta do entregador GO</p>
            </div>
            <NotificationBell to="/entregador/notificacoes" />
          </div>

          <div className="relative mt-6 flex items-end justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-black/70">
                Saldo disponível
                <EyeToggle hidden={hidden} onToggle={toggleHidden} className="-my-2 bg-black/10 text-brand-black" />
              </p>
              <p className="font-display text-[2.6rem] font-extrabold leading-none tracking-tight md:text-6xl"><AnimatedMoney cents={wallet?.available_cents} hidden={hidden} /></p>
              <p className="mt-2 text-xs font-semibold text-black/70">O ganho entra no saldo assim que você finaliza a entrega.</p>
              {(wallet?.pending_cents ?? 0) > 0 && (
                <p className="mt-1.5 inline-block rounded-full bg-black/10 px-2.5 py-1 text-xs font-bold text-black/70">
                  A liberar: {money(wallet?.pending_cents)}
                </p>
              )}
            </div>
            <Bike aria-hidden className="mb-1 hidden h-16 w-16 shrink-0 text-black/20 sm:block" />
          </div>

          <div className="relative mt-5 grid grid-cols-3 gap-2">
            {([['Hoje', sumSince(startDay)], ['Semana', sumSince(startWeek)], ['Mês', sumSince(startMonth)]] as const).map(([label, cents]) => (
              <div key={label} className="rounded-2xl bg-black/10 px-3 py-2.5">
                <p className="text-caption font-bold uppercase tracking-wide text-black/70">{label}</p>
                <p className="truncate font-display text-base font-extrabold"><AnimatedMoney cents={cents} hidden={hidden} /></p>
              </div>
            ))}
          </div>

          {/* Ações rápidas */}
          <div className="relative mt-6 flex items-start justify-between px-1 sm:justify-around">
            {quickAction('Sacar', <ArrowUpRight className="h-6 w-6" />, () => setPanel(panel === 'saque' ? null : 'saque'))}
            {quickAction('Extrato', <ReceiptText className="h-6 w-6" />, () => { txsPage.setPage(1); extratoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); })}
            {quickAction('Entregas', <Package className="h-6 w-6" />, undefined, '/entregador/entregas')}
            {quickAction('Pix', <QrCode className="h-6 w-6" />, () => setPanel(panel === 'pix' ? null : 'pix'))}
          </div>

          {panel === 'saque' && (
            <div className="relative mt-5 rounded-2xl bg-brand-black p-4 text-white">
              <p className="font-display font-extrabold">Repasse semanal via Pix</p>
              <p className="mt-1 text-sm text-white/70">
                Toda <b className="text-brand-yellow">{summary?.close_weekday_label ?? 'segunda-feira'}</b> à
                meia-noite o ciclo fecha e o valor da semana fica como <b>a receber</b>. A equipe GO
                paga o Pix na sua chave e o valor zera aqui. Entregas depois do fechamento já
                contam para a semana seguinte — nada se perde.
              </p>
              {summary && (
                <p className="mt-2 text-sm text-white/70">
                  A receber agora: <b className="text-brand-yellow">{money(summary.due_cents)}</b>
                  {' · '}acumulando nesta semana: <b className="text-brand-yellow">{money(summary.accumulating_cents)}</b>
                </p>
              )}
              {manual?.provider === 'infinitepay' && (
                <div className="mt-4 rounded-2xl bg-white/[0.06] p-3">
                  <p className="font-display font-extrabold">Solicitar saque via Pix</p>
                  <p className="mt-2 text-xs font-bold uppercase tracking-wide text-white/55">
                    Disponível para saque (líquido)
                  </p>
                  <p className="font-display text-3xl font-extrabold text-brand-yellow">
                    {money(Math.max(0, manual.requestable_cents - manual.fee_cents))}
                  </p>
                  <div className="mt-1 space-y-0.5 text-sm text-white/70">
                    <p>Saldo das corridas: <b>{money(manual.requestable_cents)}</b></p>
                    <p>Taxa de operação do gateway de pagamento: <b>− {brl(manual.fee_cents)}</b></p>
                    <p>Cai no seu Pix: <b className="text-brand-yellow">
                      {money(Math.max(0, manual.requestable_cents - manual.fee_cents))}
                    </b></p>
                  </div>
                  <p className="mt-2 rounded-xl bg-white/[0.06] p-2 text-xs leading-relaxed text-white/70">
                    O GO Delivery não cobra comissão por corrida. Sua mensalidade é fixa.
                    O desconto de {brl(manual.fee_cents)} por saque é a taxa de
                    operação do gateway de pagamento e só é cobrado no momento do saque.
                    Ao solicitar, sua carteira zera e o valor fica aguardando:
                    a equipe GO Delivery faz a transferência em até 3 horas.
                  </p>
                  {manual.pending_cents > 0 && (
                    <p className="mt-1 text-sm text-brand-yellow">
                      Saque aguardando transferência (até 3 horas):{' '}
                      <b>{money(manual.pending_cents)}</b>
                    </p>
                  )}
                  {manual.requestable_cents < manual.min_cents ? (
                    <p className="mt-2 text-sm font-semibold text-brand-yellow">
                      Saque mínimo de {brl(manual.min_cents)}: faltam{' '}
                      {brl(manual.min_cents - manual.requestable_cents)} para liberar.
                    </p>
                  ) : (
                    <div className="mt-3 space-y-2">
                      <div className="flex gap-2">
                        <Input value={manualReais} inputMode="decimal"
                          placeholder={`Valor (mín. ${brl(manual.min_cents)})`}
                          onChange={(e) => setManualReais(e.target.value)}
                          className="min-w-0 flex-1" />
                        <Button variant="outline"
                          onClick={() => setManualReais(
                            (manual.requestable_cents / 100).toFixed(2).replace('.', ','))}>
                          Solicitar tudo
                        </Button>
                      </div>
                      <p className="text-xs text-white/55">
                        O valor digitado é o bruto que sai do seu saldo. Dele desconta{' '}
                        {brl(manual.fee_cents)} da taxa de operação do gateway de
                        pagamento; o restante cai no seu Pix.
                      </p>
                      <Button block loading={manualBusy}
                        disabled={!(Math.round(Number(manualReais.replace(',', '.')) * 100) >= manual.min_cents)
                          || Math.round(Number(manualReais.replace(',', '.')) * 100) > manual.requestable_cents}
                        onClick={doManualWithdraw}>
                        Solicitar saque
                      </Button>
                    </div>
                  )}
                  {manualMsg && <div className="mt-3"><Alert tone={manualMsg.tone}>{manualMsg.text}</Alert></div>}
                  {manual.requests.length > 0 && (
                    <ul className="mt-3 divide-y divide-white/10 text-sm">
                      {manual.requests.slice(0, 5).map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                          <span className="min-w-0 flex-1 text-white/70">
                            Saque solicitado · {r.status === 'aguardando' ? 'aguardando aprovação'
                              : r.status === 'aprovado' ? 'Pix enviado'
                              : r.status === 'recusado' ? 'não aprovado' : 'cancelado'}
                            {r.requested_at ? ` · ${new Date(r.requested_at).toLocaleDateString('pt-BR')}` : ''}
                            {r.decision_note ? ` · ${r.decision_note}` : ''}
                          </span>
                          <b>{money(r.net_cents)}</b>
                          <span className="text-xs text-white/55">bruto {money(r.amount_cents)} − {brl(r.fee_cents)} taxa do gateway</span>
                          {r.status === 'aguardando' && (
                            <Button size="sm" variant="outline" loading={manualBusy}
                              onClick={() => cancelManual(r.id)}>Cancelar</Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {woovi && (woovi.recharge_provider === 'woovi' || woovi.disponivel_cents > 0) && (
                <div className="mt-4 rounded-2xl bg-white/[0.06] p-3">
                  <p className="flex flex-wrap items-center gap-2 font-display font-extrabold">
                    {carteiraStatus(woovi.status)}
                    {!woovi.enabled && <Badge tone="gray">Integração desativada</Badge>}
                  </p>
                  <p className="mt-2 text-xs font-bold uppercase tracking-wide text-white/55">
                    Disponível para saque (líquido)
                  </p>
                  <p className="font-display text-3xl font-extrabold text-brand-yellow">
                    {money(Math.max(0, woovi.disponivel_cents - woovi.withdraw_fee_cents))}
                  </p>
                  <div className="mt-1 space-y-0.5 text-sm text-white/70">
                    <p>Saldo das corridas: <b>{money(woovi.disponivel_cents)}</b></p>
                    <p>Taxa de operação do gateway de pagamento: <b>− {brl(woovi.withdraw_fee_cents)}</b></p>
                    <p>Cai no seu Pix: <b className="text-brand-yellow">
                      {money(Math.max(0, woovi.disponivel_cents - woovi.withdraw_fee_cents))}
                    </b></p>
                    <p className="text-xs text-white/55">
                      Nesta semana na carteira: {money(woovi.semana_cents)}
                      {' · '}já pago: {money(woovi.pago_cents)}
                    </p>
                  </div>
                  <p className="mt-2 rounded-xl bg-white/[0.06] p-2 text-xs leading-relaxed text-white/70">
                    O GO Delivery não cobra comissão por corrida. Sua mensalidade é fixa.
                    O desconto de {brl(woovi.withdraw_fee_cents)} por saque é a taxa de
                    operação do gateway de pagamento e só é cobrado no momento do saque.
                  </p>
                  <p className="mt-1 text-xs text-white/55">
                    {woovi.withdraw_mode === 'weekly'
                      ? `O saque é automático no fechamento (${new Date(woovi.next_close_at).toLocaleDateString('pt-BR')}).`
                      : `Você pode sacar quando quiser, com saldo mínimo de ${brl(woovi.withdraw_min_cents)}.`}
                  </p>
                  {woovi.saque_status && (
                    <p className="mt-2 text-sm text-white/70">
                      Último saque: <b>{woovi.saque_status === 'erro' ? 'recusado' : woovi.saque_status}</b>
                      {woovi.saque_amount_cents != null ? <> de {money(woovi.saque_amount_cents)}</> : null}
                    </p>
                  )}
                  {woovi.withdraw_mode !== 'weekly' && woovi.enabled && !confirmingWithdraw && (
                    <div className="mt-3 space-y-2">
                      {woovi.disponivel_cents < woovi.withdraw_min_cents ? (
                        <p className="text-sm font-semibold text-brand-yellow">
                          Saque mínimo de {brl(woovi.withdraw_min_cents)} de saldo: faltam{' '}
                          {brl(woovi.withdraw_min_cents - woovi.disponivel_cents)} para liberar.
                          Ao sacar, cai no Pix o saldo menos {brl(woovi.withdraw_fee_cents)}{' '}
                          da taxa de operação do gateway de pagamento.
                        </p>
                      ) : (
                        <>
                          <div className="flex gap-2">
                            <Input value={withdrawReais} inputMode="decimal"
                              placeholder={`Valor (mín. ${brl(woovi.withdraw_min_cents)})`}
                              onChange={(e) => setWithdrawReais(e.target.value)}
                              className="min-w-0 flex-1" />
                            <Button variant="outline"
                              onClick={() => setWithdrawReais(
                                (woovi.disponivel_cents / 100).toFixed(2).replace('.', ','))}>
                              Sacar tudo
                            </Button>
                          </div>
                          <Button block
                            disabled={woovi.status !== 'ativa'
                              || !(Math.round(Number(withdrawReais.replace(',', '.')) * 100)
                                >= woovi.withdraw_min_cents)
                              || Math.round(Number(withdrawReais.replace(',', '.')) * 100)
                                > woovi.disponivel_cents}
                            onClick={() => { setConfirmingWithdraw(true); setWithdrawMsg(null); }}>
                            Sacar
                          </Button>
                          <p className="text-xs text-white/55">
                            O valor digitado é o bruto que sai do seu saldo. Dele desconta{' '}
                            {brl(woovi.withdraw_fee_cents)} da taxa de operação do gateway
                            de pagamento; o restante fica disponível e só saca de novo ao
                            juntar {brl(woovi.withdraw_min_cents)}.
                          </p>
                        </>
                      )}
                    </div>
                  )}
                  {confirmingWithdraw && (
                    <div className="mt-3 rounded-2xl bg-brand-black p-3 text-sm">
                      {(() => {
                        const typed = Math.round(Number(withdrawReais.replace(',', '.')) * 100);
                        const bruto = Number.isFinite(typed) && typed > 0
                          ? typed : woovi.disponivel_cents;
                        return (<>
                          <p>Saldo das corridas que vai sacar: <b>{money(bruto)}</b></p>
                          <p>Taxa de operação do gateway de pagamento: <b>− {brl(woovi.withdraw_fee_cents)}</b></p>
                          <p>Cai no seu Pix{woovi.pix_mascarada ? <> ({woovi.pix_mascarada})</> : null}:{' '}
                            <b className="text-brand-yellow">
                              {money(Math.max(0, bruto - woovi.withdraw_fee_cents))}
                            </b>
                          </p>
                          <p className="text-white/60">
                            Restam {money(Math.max(0, woovi.disponivel_cents - bruto))} de saldo.
                            O GO Delivery não cobra comissão por corrida; sua mensalidade
                            é fixa e a taxa do gateway só desconta no saque.
                          </p>
                        </>);
                      })()}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button loading={withdrawing} onClick={doWithdraw}>
                          Confirmar saque
                        </Button>
                        <Button variant="outline" onClick={() => setConfirmingWithdraw(false)}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  )}
                  {withdrawMsg && <div className="mt-3"><Alert tone={withdrawMsg.tone}>{withdrawMsg.text}</Alert></div>}
                  {woovi.ultimos_saques.length > 0 && (
                    <ul className="mt-3 divide-y divide-white/10 text-sm">
                      {woovi.ultimos_saques.slice(0, 5).map((saque) => (
                        <li key={saque.id} className="flex flex-wrap items-center gap-2 py-2">
                          <span className="min-w-0 flex-1 text-white/70">
                            {saque.kind === 'weekly' ? 'Fechamento semanal' : 'Saque pelo botão'}
                            {' · '}{saque.status}
                            {saque.paid_at ? ` · ${new Date(saque.paid_at).toLocaleDateString('pt-BR')}` : ''}
                          </span>
                          <span className="text-xs text-white/55">
                            bruto {brl(saque.bruto_cents)} − taxa do gateway {brl(saque.taxa_cents ?? 0)} ={' '}
                            <b className="text-sm text-white">{brl(saque.liquido_cents)}</b>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
          {panel === 'pix' && (
            <div className="relative mt-5 rounded-2xl bg-brand-black p-4 text-white">
              <p className="font-display font-extrabold">Sua chave Pix</p>
              <p className="mt-1 text-sm text-white/70">
                {courier?.pix_key
                  ? <><Badge tone="green">Pix ativo</Badge>{' '}CPF <b className="text-brand-yellow">{maskPixCpf(courier.pix_key)}</b>{courier.pix_holder_name ? <> · {courier.pix_holder_name}</> : null}. É para ela que seus repasses são enviados.</>
                  : <><Badge tone="red">Pix pendente</Badge>{' '}Ative seu Pix para receber os repasses: a chave é o seu CPF, no seu nome.</>}
              </p>
              {!courier?.pix_key && (
                <div className="mt-3 space-y-3 rounded-2xl bg-white/[0.06] p-3 [&_label]:text-white/70">
                  <Field label="Seu CPF (chave Pix)">
                    <Input value={pixCpf} onChange={(e) => setPixCpf(maskCPF(e.target.value))}
                      inputMode="numeric" placeholder="000.000.000-00" autoComplete="off" />
                  </Field>
                  <Button block loading={activatingPix} disabled={onlyDigits(pixCpf).length !== 11} onClick={activatePix}>
                    Ativar meu Pix
                  </Button>
                </div>
              )}
              {woovi && (
                <p className="mt-2 text-sm text-white/70">
                  <b className="text-brand-yellow">{carteiraStatus(woovi.status)}</b>
                  {woovi.enabled
                    ? <> · nesta semana {money(woovi.semana_cents)} · disponível no fechamento de {new Date(woovi.next_close_at).toLocaleDateString('pt-BR')}</>
                    : <> · integração desativada, repasse manual continua igual</>}
                </p>
              )}
              {pixMsg && <div className="mt-3"><Alert tone={pixMsg.tone}>{pixMsg.text}</Alert></div>}
              {termsAcceptedAt ? (
                <p className="mt-3 text-xs font-semibold text-emerald-400">
                  Termos de repasse aceitos em {new Date(termsAcceptedAt).toLocaleDateString('pt-BR')}.
                </p>
              ) : (
                <div className="mt-3 rounded-2xl bg-white/[0.06] p-3">
                  <p className="text-xs leading-relaxed text-white/70">
                    Para receber o repasse semanal, aceite os termos: o valor do ciclo fechado
                    é pago via Pix na chave cadastrada, após confirmação da equipe GO.
                  </p>
                  <button type="button" disabled={acceptingTerms} onClick={acceptTerms}
                    className="btn-primary mt-2 h-11 px-4 text-sm">
                    {acceptingTerms ? 'Registrando…' : 'Aceitar termos de repasse'}
                  </button>
                </div>
              )}
              <Link to="/entregador/perfil" className="mt-3 inline-block rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white">
                Ver no perfil / solicitar alteração
              </Link>
            </div>
          )}
        </section>

        {/* Repasse semanal: devido x acumulando x total, sempre separados */}
        {summary && (
          <section className="mt-4 rounded-4xl border border-white/10 bg-white/[0.04] p-5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <h2 className="flex items-center gap-2 font-display text-lg font-extrabold">
                <PiggyBank className="h-5 w-5 text-brand-orange" /> Repasse semanal
              </h2>
              <p className="flex items-center gap-1.5 text-xs text-white/55">
                <CalendarClock className="h-4 w-4" />
                Fecha {summary.close_weekday_label} à meia-noite
                {' · '}próximo: {new Date(summary.next_close_at).toLocaleDateString('pt-BR')}
              </p>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-3">
              <div className="min-w-0 rounded-3xl bg-go-gradient p-3 text-brand-black sm:p-4">
                <p className="text-caption font-bold uppercase tracking-wide text-black/70">A receber</p>
                <p className="whitespace-nowrap font-display text-[13px] font-extrabold leading-tight min-[420px]:text-base sm:text-2xl"><AnimatedMoney cents={summary.due_cents} hidden={hidden} /></p>
                <p className="text-caption font-semibold text-black/70">
                  {summary.due_payouts.length
                    ? `${summary.due_payouts.reduce((a, p) => a + p.deliveries_count, 0)} entrega(s) do ciclo fechado`
                    : 'nenhum ciclo fechado'}
                </p>
              </div>
              <div className="min-w-0 rounded-3xl border border-white/10 bg-white/[0.04] p-3 sm:p-4">
                <p className="text-caption font-bold uppercase tracking-wide text-white/50">Acumulando</p>
                <p className="whitespace-nowrap font-display text-[13px] font-extrabold leading-tight min-[420px]:text-base sm:text-2xl"><AnimatedMoney cents={summary.accumulating_cents} hidden={hidden} /></p>
                <p className="text-caption text-white/50">{summary.accumulating_deliveries} entrega(s) nesta semana</p>
              </div>
              <div className="min-w-0 rounded-3xl border border-white/10 bg-white/[0.04] p-3 sm:p-4">
                <p className="text-caption font-bold uppercase tracking-wide text-white/50">Total</p>
                <p className="whitespace-nowrap font-display text-[13px] font-extrabold leading-tight min-[420px]:text-base sm:text-2xl"><AnimatedMoney cents={summary.total_cents} hidden={hidden} /></p>
                <p className="text-caption text-white/50">a receber + acumulando</p>
              </div>
            </div>
            {summary.due_cents > 0 && (
              <p className="mt-3 text-sm text-white/65">
                Seu repasse de <b className="text-brand-yellow">{money(summary.due_cents)}</b> está
                fechado e será pago via Pix na sua chave. Quando cair, esse valor zera aqui e o
                que você já ganhou nesta semana continua contando.
              </p>
            )}
          </section>
        )}

        {/* Histórico financeiro por período */}
        <section className="mt-4 rounded-4xl border border-white/10 bg-white/[0.04] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-extrabold">Meu histórico financeiro</h2>
            <div className="no-scrollbar flex max-w-full gap-1 overflow-x-auto rounded-full bg-white/10 p-1" role="tablist" aria-label="Período do histórico">
              {HISTORY_TABS.map((t) => (
                <button key={t.value} type="button" role="tab" aria-selected={histPeriod === t.value}
                  onClick={() => { setHistPeriod(t.value); setHistOffset(0); }}
                  className={cn('min-h-11 rounded-full px-3 text-xs font-bold transition sm:min-h-0 sm:py-1.5',
                    histPeriod === t.value ? 'bg-go-gradient text-white' : 'text-white/60')}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between gap-2">
            <button type="button" aria-label="Período anterior"
              onClick={() => setHistOffset((o) => Math.max(-240, o - 1))}
              className="grid h-11 w-11 place-items-center rounded-full bg-white/10 text-white active:scale-95">
              <ChevronLeft className="h-5 w-5" />
            </button>
            <p className="text-center text-sm font-semibold text-white/75">
              {history ? `${dayBR(history.range.start_date)} a ${dayBR(history.range.end_date)}` : '…'}
              {histOffset === 0 && <span className="ml-2 rounded-full bg-brand-orange/20 px-2 py-0.5 text-caption font-bold text-brand-orange">atual</span>}
            </p>
            <button type="button" aria-label="Próximo período" disabled={histOffset >= 0}
              onClick={() => setHistOffset((o) => Math.min(0, o + 1))}
              className="grid h-11 w-11 place-items-center rounded-full bg-white/10 text-white active:scale-95 disabled:opacity-30">
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
          {histLoading ? <Skeleton className="mt-4 h-40" /> : history ? (
            <>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
                {darkStat('Total ganho', <AnimatedMoney cents={history.totals.total_earned_cents} hidden={hidden} />, <PiggyBank className="h-3.5 w-3.5 text-brand-orange" />)}
                {darkStat('Entregas', <AnimatedNumber value={history.totals.deliveries} />, <Package className="h-3.5 w-3.5 text-brand-orange" />)}
                {darkStat('Repasses recebidos', <AnimatedMoney cents={history.totals.payouts_received_cents} hidden={hidden} />, <Landmark className="h-3.5 w-3.5 text-brand-orange" />)}
                {darkStat('Bônus', <AnimatedMoney cents={history.totals.bonus_cents} hidden={hidden} />, <Star className="h-3.5 w-3.5 text-brand-orange" />)}
              </div>
              {history.items.length === 0 ? (
                <p className="mt-4 text-sm text-white/50">Nenhuma movimentação neste período.</p>
              ) : (
                <ul className="mt-2 divide-y divide-white/[0.06] lg:grid lg:grid-cols-2 lg:gap-x-8">
                  {historyPage.pageItems.map((t) => {
                    const k = KIND[t.kind] ?? { label: t.kind, sign: 0 as const };
                    const place = [t.store_name, t.dropoff_district].filter(Boolean).join(' → ');
                    const signed = t.amount_cents;
                    return (
                      <li key={t.id} className="flex items-center gap-3 py-3">
                        <span className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full',
                          signed >= 0 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-brand-orange/15 text-brand-orange')}>
                          {signed >= 0 ? <ArrowDownLeft className="h-5 w-5" /> : <ArrowUpRight className="h-5 w-5" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-bold">{place || k.label}</span>
                          <span className="block truncate text-xs text-white/50">
                            {[place ? k.label : t.description, t.delivery_code, dateTime(t.created_at)].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        <span className={cn('shrink-0 font-display font-extrabold',
                          signed > 0 ? 'text-emerald-400' : signed < 0 ? 'text-brand-orange' : 'text-white')}>
                          {hidden ? '••••' : `${signed < 0 ? '−' : signed > 0 ? '+' : ''}${brl(Math.abs(signed))}`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              <Pagination dark page={historyPage.page} totalPages={historyPage.totalPages} total={historyPage.total} onPage={historyPage.setPage} />
            </>
          ) : (
            <p className="mt-4 text-sm text-white/50">Não foi possível carregar o histórico agora.</p>
          )}
        </section>

        {/* Resumo rápido */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {darkStat('Entregas na semana', <AnimatedNumber value={weekCount} />, <Package className="h-3.5 w-3.5 text-brand-orange" />)}
          {darkStat('Entregas no mês', <AnimatedNumber value={monthCount} />, <Package className="h-3.5 w-3.5 text-brand-orange" />)}
          {darkStat('Online hoje', fmtDuration(today?.online_seconds ?? 0), <Clock className="h-3.5 w-3.5 text-brand-orange" />)}
          {darkStat('Avaliação', 'Em breve', <Star className="h-3.5 w-3.5 text-brand-orange" />)}
        </div>

        <div className="mt-4"><SubscriptionCard dark /></div>

        <div className="mt-4 grid min-w-0 gap-4 lg:grid-cols-5">
          {/* Gráfico */}
          <section className="min-w-0 overflow-hidden rounded-4xl border border-white/10 bg-white/[0.04] p-5 lg:col-span-3">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-extrabold">Ganhos por dia</h2>
              <div className="flex gap-1 rounded-full bg-white/10 p-1">
                {([['7d', '7 dias'], ['30d', '30 dias'], ['12w', '12 sem.']] as [Range, string][]).map(([v, label]) => (
                  <button key={v} type="button" onClick={() => setRange(v)}
                    className={cn('rounded-full px-3 py-1.5 text-xs font-bold transition', range === v ? 'bg-go-gradient text-white' : 'text-white/60')}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="h-48 w-full min-w-0 md:h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart key={range} data={chart}>
                  <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} interval="preserveStartEnd" tick={{ fill: 'rgba(255,255,255,0.55)' }} />
                  <Tooltip formatter={(v: number) => (hidden ? 'R$ ••••' : brl(Math.round(v * 100)))} cursor={{ fill: 'rgba(255,96,0,0.10)' }}
                    contentStyle={{ background: '#101010', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 14, color: '#fff' }} />
                  <Bar dataKey="value" radius={[8, 8, 0, 0]} isAnimationActive animationDuration={700} animationEasing="ease-out">
                    {chart.map((_, i) => <Cell key={i} fill={i === chart.length - 1 ? '#FFC000' : '#FF5A00'} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Transações recentes / extrato */}
          <section ref={extratoRef} className="min-w-0 scroll-mt-5 rounded-4xl border border-white/10 bg-white/[0.04] p-5 lg:col-span-2">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-extrabold">Transações recentes</h2>
            </div>
            {loading ? <Skeleton className="h-40" /> : txs.length === 0 ? (
              <EmptyState art="estrela" title="Sem movimentações" text="Seus ganhos aparecem aqui após cada entrega." />
            ) : (
              <ul className="divide-y divide-white/[0.06]">
                {txsPage.pageItems.map((t) => {
                  const k = KIND[t.kind] ?? { label: t.kind, sign: 0 as const };
                  const place = [t.store_name, t.dropoff_district].filter(Boolean).join(' → ');
                  return (
                    <li key={t.id} className="flex items-center gap-3 py-3">
                      <span className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full',
                        k.sign >= 0 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-brand-orange/15 text-brand-orange')}>
                        {k.sign >= 0 ? <ArrowDownLeft className="h-5 w-5" /> : <ArrowUpRight className="h-5 w-5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold">{place || k.label}</span>
                        <span className="block truncate text-xs text-white/50">
                          {[place ? k.label : t.description, t.delivery_code, dateTime(t.created_at)].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className={cn('shrink-0 font-display font-extrabold', k.sign > 0 ? 'text-emerald-400' : k.sign < 0 ? 'text-brand-orange' : 'text-white')}>
                        {hidden ? '••••' : `${k.sign < 0 ? '−' : k.sign > 0 ? '+' : ''}${brl(Math.abs(t.amount_cents))}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {!loading && <Pagination dark page={txsPage.page} totalPages={txsPage.totalPages} total={txsPage.total} onPage={txsPage.setPage} />}
          </section>
        </div>

        {/* Repasses */}
        <section className="mt-4 rounded-4xl border border-white/10 bg-white/[0.04] p-5">
          <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-lg font-extrabold">Repasses</h2>
            {payouts.some((p) => p.status === 'done') && (
              <p className="text-sm text-white/60">
                Total já repassado:{' '}
                <b className="font-display text-white">
                  {money(payouts.filter((p) => p.status === 'done').reduce((s, p) => s + p.amount_cents, 0))}
                </b>
                {(() => {
                  const last = payouts.find((p) => p.status === 'done');
                  return last ? <> · último em {new Date(last.created_at).toLocaleDateString('pt-BR')}</> : null;
                })()}
              </p>
            )}
          </div>
          {payouts.length === 0 ? (
            <p className="text-sm text-white/50">
              Nenhum repasse realizado ainda. O primeiro cai após o fechamento do ciclo semanal.
            </p>
          ) : (
            <ul className="divide-y divide-white/[0.06] lg:grid lg:grid-cols-2 lg:gap-x-8">
              {payoutsPage.pageItems.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/10 text-brand-yellow"><Landmark className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">
                      {new Date(p.period_start + 'T12:00').toLocaleDateString('pt-BR')} a {new Date(p.period_end + 'T12:00').toLocaleDateString('pt-BR')}
                    </span>
                    <Badge tone={p.status === 'done' ? 'green' : p.status === 'failed' ? 'red' : 'yellow'}>
                      {{ done: 'Pago', failed: 'Falhou', processing: 'Processando', scheduled: 'Agendado' }[p.status] ?? p.status}
                    </Badge>
                  </span>
                  <span className="shrink-0 font-display font-extrabold">{hidden ? '••••' : brl(p.amount_cents)}</span>
                </li>
              ))}
            </ul>
          )}
          <Pagination dark page={payoutsPage.page} totalPages={payoutsPage.totalPages} total={payoutsPage.total} onPage={payoutsPage.setPage} />
        </section>
      </Page>
      <BottomNav items={courierNav} action={courierAction} />
    </div>
  );
}
