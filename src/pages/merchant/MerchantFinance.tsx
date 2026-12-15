import { useEffect, useMemo, useState } from 'react';
import { FileDown, FileSpreadsheet, Receipt, Wallet } from 'lucide-react';
import { BottomNav, merchantNav, Page } from '@/components/layout';
import { CourierHero as GoHero } from '@/pages/courier/ui';
import { EmptyState } from '@/components/brand';
import { Badge, Button, Chips, Field, Input, Skeleton, Stat } from '@/components/ui';
import { apiGet, unwrapList } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { useCapabilities } from '@/hooks/useCapabilities';
import { brl, dateTime } from '@/lib/format';
import { downloadCSV, downloadPDF } from '@/lib/export';
import { RechargeSection } from './RechargeSection';

interface PaymentRow {
  id: string; created_at: string; confirmed_at: string | null; amount_cents: number; method: string; status: string;
  receipt_url: string | null; invoice_url: string | null; environment: string; deliveries: { code: string; recipient_name: string; dropoff_district: string } | null;
}
type Period = 'today' | 'week' | 'month' | 'custom';
interface CreditTx { id: string; kind: string; amount_cents: number; balance_after_cents: number; description: string | null; delivery_code: string | null; created_at: string }
const CREDIT_LABEL: Record<string, string> = {
  admin_credit: 'Crédito adicionado', admin_debit: 'Crédito removido',
  delivery_debit: 'Corrida paga com créditos', delivery_refund: 'Crédito devolvido (cancelamento)',
};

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

export default function MerchantFinance() {
  const { profile } = useAuth();
  const { caps } = useCapabilities();
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [credits, setCredits] = useState<{ balance_cents: number; transactions: CreditTx[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<Period>('month');
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [to, setTo] = useState(today);

  useEffect(() => {
    if (!profile) return;
    apiGet<{ balance_cents: number; transactions: CreditTx[] }>('/merchant/credits')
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

  return (
    <div className="min-h-dvh bg-white">
      <GoHero wide title="Financeiro" subtitle={caps && !caps.payments ? 'Pagamentos ainda não configurados' : caps?.payments_environment === 'sandbox' ? 'Ambiente de testes (sandbox)' : 'O que você pagou pelas entregas'} />
      <Page wide>
        <div className="grid gap-3 lg:grid-cols-[1.2fr_2fr] lg:items-stretch"><div className="flex items-center gap-4 rounded-3xl bg-brand-black p-5 text-white md:p-6">
          <div className="grid h-12 w-12 place-items-center rounded-2xl bg-go-gradient"><Wallet className="h-6 w-6" /></div>
          <div>
            <p className="text-sm text-white/60">Créditos do app</p>
            <p className="font-display text-3xl font-extrabold">{credits ? brl(credits.balance_cents) : '—'}</p>
            <p className="text-xs text-white/50">Use o saldo para chamar entregadores sem Pix ou cartão.</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Hoje" value={brl(totals.today)} />
          <Stat label="Semana" value={brl(totals.week)} />
          <Stat label="Mês" value={brl(totals.month)} />
        </div></div>
        <RechargeSection />
        <div className="no-scrollbar mt-8 overflow-x-auto">
          <Chips value={period} onChange={setPeriod} options={[{ value: 'today', label: 'Hoje' }, { value: 'week', label: 'Semana' }, { value: 'month', label: 'Mês' }, { value: 'custom', label: 'Período' }]} />
        </div>
        {period === 'custom' && (
          <div className="mt-3 grid max-w-xl grid-cols-2 gap-3">
            <Field label="De"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Até"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <Button variant="outline" size="sm" disabled={!list.length} onClick={() => downloadCSV(`go-delivery-${from}-${to}.csv`, header, exportRows)}><FileSpreadsheet className="h-4 w-4" />CSV</Button>
          <Button variant="outline" size="sm" disabled={!list.length} onClick={() => downloadPDF(`go-delivery-${period}.pdf`, 'Relatório de entregas', label, header, exportRows, `Total pago: ${brl(listTotal)}`)}><FileDown className="h-4 w-4" />PDF</Button>
        </div>
        {credits && credits.transactions.length > 0 && (
          <>
            <h2 className="mb-2 mt-6 text-lg font-bold">Extrato de créditos</h2>
            <div className="card divide-y divide-black/5 p-2">
              {credits.transactions.map((t) => (
                <div key={t.id} className="flex items-center gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{t.description || CREDIT_LABEL[t.kind] || t.kind}{t.delivery_code ? ` · ${t.delivery_code}` : ''}</p>
                    <p className="text-xs text-brand-muted">{dateTime(t.created_at)} · saldo após: {brl(t.balance_after_cents)}</p>
                  </div>
                  <p className={`font-display font-bold ${t.amount_cents >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                    {t.amount_cents >= 0 ? '+' : '−'}{brl(Math.abs(t.amount_cents))}
                  </p>
                </div>
              ))}
            </div>
          </>
        )}
        <h2 className="mb-2 mt-6 text-lg font-bold">Histórico de pagamentos</h2>
        {loading ? <Skeleton className="h-40" /> : list.length === 0 ? <EmptyState art="cupom" title="Sem pagamentos no período" /> : (
          <div className="card divide-y divide-black/5 p-2">
            {list.map((r) => (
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
                <p className="font-display font-bold">{brl(r.amount_cents)}</p>
              </div>
            ))}
          </div>
        )}
      </Page>
      <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}
