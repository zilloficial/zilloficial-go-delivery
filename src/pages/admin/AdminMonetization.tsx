import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart,
  Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  Coins, Download, FileDown, FileSpreadsheet, History, Landmark, Pencil, Plus,
  RefreshCw, RotateCcw, Save, Trash2, TriangleAlert, Wallet,
} from 'lucide-react';
import { AdminPage } from './AdminLayout';
import { Alert, Badge, Button, Card, Field, Input, Select, Skeleton } from '@/components/ui';
import { apiDelete, apiGet, apiPost, apiPut, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { downloadCSV, downloadPDF } from '@/lib/export';
import { brl, dateTime } from '@/lib/format';
import {
  centsToInput, dateBR, downloadApiFile, feeCentsFor, parseMoneyToCents, pctFromBps,
  type MonetizationConfig, type MonetizationModel, type RechargePackage, type RechargeTier,
} from '@/lib/monetization';
import { cn } from '@/lib/cn';
import { pricingPayload, type RawPricing } from '@/lib/pricing';
import {
  DistancePricingFields, formFromPricing, pricingFromForm, type DistancePricingForm,
} from './DistancePricingFields';
import { InfinitePayCard } from './InfinitePayCard';

/* ------------------------------------------------------------------ utils */

type Row = Record<string, unknown>;
const asRow = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {});

/** Procura uma chave numérica no objeto e nos agrupamentos comuns da API. */
function pickNum(data: Row, keys: string[]): number | null {
  const scopes = [data, asRow(data.indicators), asRow(data.kpis), asRow(data.summary),
    asRow(data.totals), asRow(data.metrics), asRow(data.overview)];
  for (const scope of scopes) {
    for (const k of keys) {
      const v = scope[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
  }
  return null;
}

function pickArray(data: Row, keys: string[]): Row[] {
  const scopes = [data, asRow(data.charts), asRow(data.series_by), asRow(data.breakdown)];
  for (const scope of scopes) {
    for (const k of keys) {
      const v = scope[k];
      if (Array.isArray(v) && v.length) return v.map(asRow);
    }
  }
  return [];
}

const numOf = (r: Row, keys: string[]): number => {
  for (const k of keys) if (typeof r[k] === 'number') return r[k] as number;
  return 0;
};
const strOf = (r: Row, keys: string[]): string => {
  for (const k of keys) if (typeof r[k] === 'string' && r[k]) return r[k] as string;
  return '';
};

function fmtValue(key: string, v: unknown): string {
  if (v == null || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  if (typeof v === 'number') {
    if (key.endsWith('_cents')) return brl(v);
    if (key.endsWith('_bps')) return pctFromBps(v);
    if (key.endsWith('_percent') || key === 'churn_rate') return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
    return v.toLocaleString('pt-BR');
  }
  if (typeof v === 'string' && /(_at|_date|date)$/.test(key) && !Number.isNaN(Date.parse(v))) {
    return v.includes('T') ? dateTime(v) : dateBR(v);
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

const COLUMN_LABEL: Record<string, string> = {
  id: 'ID', created_at: 'Data', paid_at: 'Pago em', date: 'Data', kind: 'Tipo', type: 'Tipo',
  source: 'Fonte', status: 'Status', status_label: 'Status', method: 'Forma', description: 'Descrição',
  amount_cents: 'Valor', total_cents: 'Total', credits_cents: 'Créditos', fee_cents: 'Taxa', fee_bps: 'Taxa %',
  price_cents: 'Mensalidade', courier_name: 'Entregador', courier_id: 'Entregador', merchant_name: 'Lojista',
  merchant_id: 'Lojista', name: 'Nome', email: 'E-mail', city: 'Cidade', plan_name: 'Plano',
  next_due_at: 'Vencimento', current_period_end: 'Fim do período', trial_ends_at: 'Fim do grátis',
  days_overdue: 'Dias em atraso', days_remaining: 'Dias restantes', trial: 'Grátis', blocked: 'Bloqueado',
  auto_renew: 'Renovação automática', action: 'Ação', actor_name: 'Quem fez', actor: 'Quem fez',
  reason: 'Motivo', entity: 'Item', changes: 'Alterações', balance_cents: 'Saldo',
  reserved_cents: 'Reservado', package_name: 'Pacote', receipt_url: 'Comprovante',
};

function GenericTable({ rows, emptyText, priority = [] }: { rows: Row[]; emptyText: string; priority?: string[] }) {
  const columns = useMemo(() => {
    const seen: string[] = [];
    for (const r of rows.slice(0, 50)) for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
    const hidden = new Set(['id', 'courier_id', 'merchant_id', 'package_id', 'payment_id', 'metadata']);
    const cols = [...priority.filter((k) => seen.includes(k)),
      ...seen.filter((k) => !priority.includes(k) && !hidden.has(k))];
    return cols.slice(0, 9);
  }, [rows, priority]);

  if (!rows.length) return <Card><p className="text-sm text-brand-muted">{emptyText}</p></Card>;
  return (
    <Card className="overflow-x-auto p-0">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr className="border-b border-black/5 text-xs uppercase tracking-wide text-brand-muted">
            {columns.map((c) => <th key={c} className="px-4 py-3 font-semibold">{COLUMN_LABEL[c] ?? c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={String(r.id ?? i)} className="border-b border-black/5 last:border-0 hover:bg-brand-bg/60">
              {columns.map((c) => (
                <td key={c} className={cn('max-w-[260px] truncate px-4 py-3', c.endsWith('_cents') && 'font-display font-bold')}>
                  {c === 'receipt_url' && typeof r[c] === 'string'
                    ? <a href={r[c] as string} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-orange">Abrir</a>
                    : fmtValue(c, r[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function useFetch<T>(path: string, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setData(await apiGet<T>(path)); }
    catch (e) { setError(errorMessage(e)); }
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => { void load(); }, [load]);
  return { data, loading, error, reload: load, setData };
}

function LoadState({ loading, error, onRetry, children }: {
  loading: boolean; error: string | null; onRetry: () => void; children: ReactNode;
}) {
  if (loading) return <div className="space-y-3"><Skeleton className="h-32" /><Skeleton className="h-64" /></div>;
  if (error) {
    return (
      <Card className="text-center">
        <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
        <p className="mt-2 font-bold">Não foi possível carregar</p>
        <p className="mt-1 text-sm text-brand-muted">{error}</p>
        <Button className="mt-4" onClick={onRetry}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
      </Card>
    );
  }
  return <>{children}</>;
}

/* ---------------------------------------------------------------- filtros */

type Preset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'last_month' | 'year' | 'custom';
const PRESETS: { value: Preset; label: string }[] = [
  { value: 'today', label: 'Hoje' }, { value: 'yesterday', label: 'Ontem' },
  { value: '7d', label: '7 dias' }, { value: '30d', label: '30 dias' },
  { value: 'month', label: 'Mês atual' }, { value: 'last_month', label: 'Mês anterior' },
  { value: 'year', label: 'Ano' }, { value: 'custom', label: 'Personalizado' },
];

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function presetRange(p: Preset, from: string, to: string): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (p) {
    case 'today': return { from: isoDay(start), to: isoDay(start) };
    case 'yesterday': { const y = new Date(start); y.setDate(y.getDate() - 1); return { from: isoDay(y), to: isoDay(y) }; }
    case '7d': { const s = new Date(start); s.setDate(s.getDate() - 6); return { from: isoDay(s), to: isoDay(start) }; }
    case '30d': { const s = new Date(start); s.setDate(s.getDate() - 29); return { from: isoDay(s), to: isoDay(start) }; }
    case 'month': return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoDay(start) };
    case 'last_month': return {
      from: isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
      to: isoDay(new Date(now.getFullYear(), now.getMonth(), 0)),
    };
    case 'year': return { from: isoDay(new Date(now.getFullYear(), 0, 1)), to: isoDay(start) };
    default: return { from, to };
  }
}

interface Filters { preset: Preset; from: string; to: string; city: string; merchantId: string; courierId: string }

function filterQuery(f: Filters): string {
  const r = presetRange(f.preset, f.from, f.to);
  const q = new URLSearchParams();
  if (r.from) q.set('from', r.from);
  if (r.to) q.set('to', r.to);
  if (f.city.trim()) q.set('city', f.city.trim());
  if (f.merchantId.trim()) q.set('merchant_id', f.merchantId.trim());
  if (f.courierId.trim()) q.set('courier_id', f.courierId.trim());
  const s = q.toString();
  return s ? `?${s}` : '';
}

function FilterBar({ f, setF }: { f: Filters; setF: (f: Filters) => void }) {
  return (
    <Card className="mb-5 p-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Período">
        {PRESETS.map((p) => (
          <button key={p.value} type="button" onClick={() => setF({ ...f, preset: p.value })}
            className={cn('rounded-2xl border px-3.5 py-2 text-sm font-semibold transition',
              f.preset === p.value ? 'border-brand-orange bg-orange-50 text-brand-orange' : 'border-black/10 hover:bg-brand-bg')}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {f.preset === 'custom' && (
          <>
            <Field label="De"><Input type="date" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
            <Field label="Até"><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          </>
        )}
        <Field label="Cidade"><Input value={f.city} placeholder="Todas" onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
        <Field label="Lojista (ID)"><Input value={f.merchantId} placeholder="Todos" onChange={(e) => setF({ ...f, merchantId: e.target.value })} /></Field>
        <Field label="Entregador (ID)"><Input value={f.courierId} placeholder="Todos" onChange={(e) => setF({ ...f, courierId: e.target.value })} /></Field>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ visão geral */

const INDICATORS: { label: string; keys: string[]; kind: 'money' | 'number' | 'pct' }[] = [
  { label: 'Receita total', keys: ['revenue_total_cents', 'total_revenue_cents', 'revenue_cents', 'gross_revenue_cents'], kind: 'money' },
  { label: 'Receita de assinaturas', keys: ['subscription_revenue_cents', 'subscriptions_revenue_cents'], kind: 'money' },
  { label: 'Receita de taxas de recarga', keys: ['recharge_fee_revenue_cents', 'recharge_fees_cents', 'fee_revenue_cents'], kind: 'money' },
  { label: 'Receita de comissão', keys: ['commission_revenue_cents', 'commission_cents'], kind: 'money' },
  { label: 'MRR (receita recorrente mensal)', keys: ['mrr_cents'], kind: 'money' },
  { label: 'Volume transacionado', keys: ['volume_cents', 'transaction_volume_cents', 'gmv_cents'], kind: 'money' },
  { label: 'Créditos vendidos', keys: ['credits_sold_cents', 'recharged_cents', 'recharges_cents'], kind: 'money' },
  { label: 'Saldo de créditos dos lojistas', keys: ['merchant_balance_cents', 'credits_balance_cents', 'balance_cents'], kind: 'money' },
  { label: 'Reservado em entregas', keys: ['reserved_cents', 'credits_reserved_cents'], kind: 'money' },
  { label: 'Devido aos entregadores', keys: ['courier_payable_cents', 'owed_to_couriers_cents', 'courier_balance_cents'], kind: 'money' },
  { label: 'Repasses feitos', keys: ['payouts_cents', 'payout_total_cents', 'paid_out_cents'], kind: 'money' },
  { label: 'Assinaturas ativas', keys: ['active_subscriptions', 'subscriptions_active'], kind: 'number' },
  { label: 'Assinaturas em período grátis', keys: ['trial_subscriptions', 'subscriptions_trial'], kind: 'number' },
  { label: 'Assinaturas vencidas', keys: ['overdue_subscriptions', 'expired_subscriptions', 'delinquent_subscriptions'], kind: 'number' },
  { label: 'Novas assinaturas', keys: ['new_subscriptions'], kind: 'number' },
  { label: 'Cancelamentos', keys: ['cancelled_subscriptions', 'cancellations'], kind: 'number' },
  { label: 'Churn', keys: ['churn_percent', 'churn_rate_percent', 'churn_rate'], kind: 'pct' },
  { label: 'Ticket médio', keys: ['average_ticket_cents', 'avg_ticket_cents', 'ticket_medio_cents'], kind: 'money' },
  { label: 'Entregas', keys: ['deliveries', 'deliveries_count', 'total_deliveries'], kind: 'number' },
  { label: 'Tarifa média da entrega', keys: ['average_fare_cents', 'avg_fare_cents'], kind: 'money' },
  { label: 'Inadimplência (valor)', keys: ['delinquency_cents', 'overdue_amount_cents'], kind: 'money' },
  { label: 'Recargas', keys: ['recharges_count', 'recharges'], kind: 'number' },
];

const CHART_COLORS = ['#FF5A00', '#101010', '#FFB800', '#16a34a', '#dc2626', '#7c3aed', '#0891b2'];

function ChartCard({ title, children, empty }: { title: string; children: ReactNode; empty?: boolean }) {
  return (
    <Card className="p-5">
      <h3 className="font-display font-extrabold">{title}</h3>
      {empty
        ? <p className="mt-3 text-sm text-brand-muted">Sem dados da API para este gráfico no período.</p>
        : <div className="mt-3 h-64">{children}</div>}
    </Card>
  );
}

const moneyTick = (v: number) => `R$ ${(v / 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`;
const chartTooltip = {
  formatter: (value: number | string, name: string): [string, string] => [
    /\(R\$\)|receita|valor|créditos|repasses|entrada|saída/i.test(name) && typeof value === 'number'
      ? brl(value) : String(value), name,
  ],
};

function OverviewTab({ filters }: { filters: Filters }) {
  const q = filterQuery(filters);
  const { data, loading, error, reload } = useFetch<Row>(`/admin/monetization/dashboard${q}`);
  const [exporting, setExporting] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);

  const indicators = useMemo(() => {
    if (!data) return [];
    return INDICATORS
      .map((i) => ({ ...i, value: pickNum(data, i.keys) }))
      .filter((i) => i.value != null) as { label: string; kind: string; value: number }[];
  }, [data]);

  const series = useMemo(() => (data ? pickArray(data, ['series', 'evolution', 'daily', 'revenue_series', 'timeline']) : []), [data]);
  const bySource = useMemo(() => (data ? pickArray(data, ['revenue_by_source', 'by_source', 'sources']) : []), [data]);
  const byPackage = useMemo(() => (data ? pickArray(data, ['recharges_by_package', 'by_package', 'packages_sold', 'package_sales']) : []), [data]);

  const points = series.map((r) => ({
    label: strOf(r, ['label', 'date', 'day', 'period']) || dateBR(strOf(r, ['created_at'])),
    receita: numOf(r, ['revenue_cents', 'revenue_total_cents', 'total_cents', 'amount_cents']),
    receitaAnterior: numOf(r, ['revenue_previous_cents', 'previous_revenue_cents']),
    assinaturas: numOf(r, ['subscriptions', 'active_subscriptions', 'new_subscriptions', 'subscriptions_count']),
    recargas: numOf(r, ['recharges_cents', 'credits_sold_cents', 'recharge_cents']),
    inadimplencia: numOf(r, ['delinquency_cents', 'overdue_cents', 'overdue_amount_cents']),
    entrada: numOf(r, ['inflow_cents', 'credits_in_cents', 'received_cents']),
    saida: numOf(r, ['outflow_cents', 'payouts_cents', 'paid_out_cents']),
  }));
  const has = (k: keyof typeof points[number]) => points.some((p) => Number(p[k]) !== 0);
  const sourceData = bySource.map((r) => ({
    name: strOf(r, ['label', 'source', 'name', 'kind']) || 'Fonte',
    value: numOf(r, ['amount_cents', 'revenue_cents', 'total_cents', 'value_cents']),
  })).filter((s) => s.value !== 0);
  const packageData = byPackage.map((r) => ({
    name: strOf(r, ['label', 'package_name', 'name']) || 'Pacote',
    creditos: numOf(r, ['credits_cents', 'amount_cents', 'total_cents']),
    quantidade: numOf(r, ['count', 'quantity', 'sales']),
  }));

  const exportCsv = async () => {
    setExporting('csv'); setMsg(null);
    try {
      await downloadApiFile(`/admin/monetization/export.csv${q}`, 'go-delivery-monetizacao.csv');
      setMsg({ tone: 'green', text: 'CSV exportado.' });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setExporting(null);
  };

  const exportTransactions = async (format: 'pdf' | 'excel') => {
    setExporting(format); setMsg(null);
    try {
      const raw = await apiGet<unknown>(`/admin/monetization/transactions${q}`);
      const rows = unwrapList<Row>(raw, 'items', 'transactions');
      const header = ['Data', 'Tipo', 'Fonte', 'Status', 'Valor (R$)'];
      const body = rows.map((r) => [
        dateTime(strOf(r, ['created_at', 'paid_at'])),
        strOf(r, ['kind', 'type']), strOf(r, ['source']), strOf(r, ['status', 'status_label']),
        (numOf(r, ['amount_cents', 'total_cents']) / 100).toFixed(2).replace('.', ','),
      ]);
      if (format === 'excel') {
        downloadCSV('go-delivery-monetizacao-transacoes.csv', header, body);
      } else {
        const totals = indicators.map((i) =>
          `${i.label}: ${i.kind === 'money' ? brl(i.value) : i.kind === 'pct' ? `${i.value}%` : i.value}`).join(' · ');
        await downloadPDF('go-delivery-monetizacao.pdf', 'Monetização — transações',
          `${presetRange(filters.preset, filters.from, filters.to).from} a ${presetRange(filters.preset, filters.from, filters.to).to}`,
          header, body, totals || undefined);
      }
      setMsg({ tone: 'green', text: format === 'pdf' ? 'PDF exportado.' : 'Planilha (CSV p/ Excel) exportada.' });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setExporting(null);
  };

  return (
    <LoadState loading={loading} error={error} onRetry={reload}>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" loading={exporting === 'csv'} onClick={exportCsv}>
          <Download className="h-4 w-4" /> Exportar CSV
        </Button>
        <Button variant="outline" size="sm" loading={exporting === 'excel'} onClick={() => exportTransactions('excel')}>
          <FileSpreadsheet className="h-4 w-4" /> Excel (CSV)
        </Button>
        <Button variant="outline" size="sm" loading={exporting === 'pdf'} onClick={() => exportTransactions('pdf')}>
          <FileDown className="h-4 w-4" /> PDF
        </Button>
      </div>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      {indicators.length ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
          {indicators.map((i) => (
            <div key={i.label} className="rounded-3xl bg-brand-black p-4 text-white shadow-soft">
              <p className="text-xs font-semibold uppercase tracking-wide text-white/55">{i.label}</p>
              <p className="mt-1 font-display text-2xl font-extrabold">
                {i.kind === 'money' ? brl(i.value)
                  : i.kind === 'pct' ? `${i.value.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`
                  : i.value.toLocaleString('pt-BR')}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <Card><p className="text-sm text-brand-muted">A API não retornou indicadores para o período/filtros escolhidos.</p></Card>
      )}

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <ChartCard title="Evolução da receita" empty={!points.length || !has('receita')}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11 }} width={72} />
              <Tooltip {...chartTooltip} />
              <Area type="monotone" dataKey="receita" name="Receita (R$)" stroke="#FF5A00" fill="#FF5A00" fillOpacity={0.18} strokeWidth={2.5} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Receita por fonte" empty={!sourceData.length}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={sourceData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={2}>
                {sourceData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
              </Pie>
              <Tooltip formatter={(v: unknown) => [brl(Number(v)), 'Receita']} />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Assinaturas" empty={!points.length || !has('assinaturas')}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} width={40} allowDecimals={false} />
              <Tooltip />
              <Bar dataKey="assinaturas" name="Assinaturas" fill="#101010" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Recargas de créditos" empty={!points.length || !has('recargas')}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11 }} width={72} />
              <Tooltip {...chartTooltip} />
              <Bar dataKey="recargas" name="Créditos vendidos (R$)" fill="#FF5A00" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Pacotes mais vendidos" empty={!packageData.length}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={packageData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="name" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11 }} width={72} />
              <Tooltip {...chartTooltip} />
              <Bar dataKey="creditos" name="Créditos (R$)" fill="#FFB800" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Inadimplência" empty={!points.length || !has('inadimplencia')}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11 }} width={72} />
              <Tooltip {...chartTooltip} />
              <Area type="monotone" dataKey="inadimplencia" name="Inadimplência (R$)" stroke="#dc2626" fill="#dc2626" fillOpacity={0.15} strokeWidth={2.5} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Comparativo com o período anterior" empty={!points.length || !has('receitaAnterior')}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11 }} width={72} />
              <Tooltip {...chartTooltip} />
              <Legend />
              <Line type="monotone" dataKey="receita" name="Receita atual (R$)" stroke="#FF5A00" strokeWidth={2.5} dot={false} />
              <Line type="monotone" dataKey="receitaAnterior" name="Receita anterior (R$)" stroke="#101010" strokeWidth={2} strokeDasharray="5 4" dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Fluxo (entradas × repasses)" empty={!points.length || (!has('entrada') && !has('saida'))}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#00000012" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11 }} width={72} />
              <Tooltip {...chartTooltip} />
              <Legend />
              <Bar dataKey="entrada" name="Entradas (R$)" fill="#16a34a" radius={[6, 6, 0, 0]} />
              <Bar dataKey="saida" name="Repasses (R$)" fill="#101010" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>
    </LoadState>
  );
}

/* ------------------------------------------------------------------ assinaturas */

const SUB_ACTIONS: { value: string; label: string; needs?: 'days' | 'discount' }[] = [
  { value: 'grant_days', label: 'Conceder dias grátis', needs: 'days' },
  { value: 'exempt', label: 'Isentar mensalidade' },
  { value: 'discount', label: 'Aplicar desconto', needs: 'discount' },
  { value: 'charge', label: 'Cobrar agora' },
  { value: 'suspend', label: 'Suspender (bloquear chamados)' },
  { value: 'cancel', label: 'Cancelar assinatura' },
];

function SubscriptionsTab() {
  const { data, loading, error, reload } = useFetch<unknown>('/admin/monetization/subscriptions');
  const rows = unwrapList<Row>(data, 'items', 'subscriptions');
  const [target, setTarget] = useState<Row | null>(null);
  const [action, setAction] = useState('grant_days');
  const [days, setDays] = useState('30');
  const [discount, setDiscount] = useState('10');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const spec = SUB_ACTIONS.find((a) => a.value === action);

  const run = async () => {
    if (!target) return;
    const courierId = strOf(target, ['courier_id', 'id']);
    if (!courierId) return setMsg({ tone: 'red', text: 'Assinatura sem identificação do entregador.' });
    if (reason.trim().length < 3) return setMsg({ tone: 'red', text: 'Informe o motivo da ação.' });
    setBusy(true); setMsg(null);
    try {
      await apiPost(`/admin/monetization/subscriptions/${encodeURIComponent(courierId)}/action`, {
        action,
        ...(spec?.needs === 'days' ? { days: Math.max(1, Number(days) || 0) } : {}),
        ...(spec?.needs === 'discount' ? { discount_bps: Math.round((Number(discount.replace(',', '.')) || 0) * 100) } : {}),
        reason: reason.trim(),
      });
      setMsg({ tone: 'green', text: 'Ação aplicada à assinatura.' });
      setTarget(null); setReason('');
      await reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <LoadState loading={loading} error={error} onRetry={reload}>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {target && (
        <Card className="mb-5 border-2 border-brand-orange/30 p-5">
          <h3 className="font-display font-extrabold">
            {strOf(target, ['courier_name', 'name', 'email']) || 'Entregador'} — gerenciar assinatura
          </h3>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Ação">
              <Select value={action} onChange={(e) => setAction(e.target.value)}>
                {SUB_ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
              </Select>
            </Field>
            {spec?.needs === 'days' && (
              <Field label="Dias grátis"><Input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
            )}
            {spec?.needs === 'discount' && (
              <Field label="Desconto (%)"><Input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
            )}
            <Field label="Motivo (obrigatório)" className="sm:col-span-2">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: compensação por falha no app" />
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button loading={busy} onClick={run}>Aplicar ação</Button>
            <Button variant="outline" onClick={() => setTarget(null)}>Cancelar</Button>
          </div>
        </Card>
      )}
      {rows.length ? (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className="border-b border-black/5 text-xs uppercase tracking-wide text-brand-muted">
                <th className="px-4 py-3">Entregador</th><th className="px-4 py-3">Plano</th>
                <th className="px-4 py-3">Status</th><th className="px-4 py-3">Mensalidade</th>
                <th className="px-4 py-3">Vencimento</th><th className="px-4 py-3">Dias restantes</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={String(r.id ?? r.courier_id ?? i)} className="border-b border-black/5 last:border-0 hover:bg-brand-bg/60">
                  <td className="px-4 py-3">
                    <span className="block font-semibold">{strOf(r, ['courier_name', 'name']) || '—'}</span>
                    <span className="block text-xs text-brand-muted">{strOf(r, ['email', 'city'])}</span>
                  </td>
                  <td className="px-4 py-3">{strOf(r, ['plan_name']) || '—'}</td>
                  <td className="px-4 py-3">
                    <Badge tone={r.blocked ? 'red' : r.trial ? 'yellow' : 'green'}>
                      {strOf(r, ['status_label', 'status']) || '—'}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 font-display font-bold">{brl(numOf(r, ['price_cents']))}</td>
                  <td className="px-4 py-3">{dateBR(strOf(r, ['next_due_at', 'current_period_end', 'trial_ends_at']) || null)}</td>
                  <td className="px-4 py-3">{typeof r.days_remaining === 'number' ? r.days_remaining : '—'}</td>
                  <td className="px-4 py-3 text-right">
                    <Button size="sm" variant="outline" onClick={() => { setTarget(r); setMsg(null); }}>Gerenciar</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : (
        <Card><p className="text-sm text-brand-muted">Nenhuma assinatura retornada pela API.</p></Card>
      )}
    </LoadState>
  );
}

/* ------------------------------------------------------------------ pacotes */

interface PackageForm { id: string | null; name: string; credits: string; feePct: string; badge: string; sort: string }

function PackagesTab() {
  const { data, loading, error, reload } = useFetch<unknown>('/admin/monetization/packages');
  const packages = unwrapList<RechargePackage>(data, 'items', 'packages')
    .slice().sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const empty: PackageForm = { id: null, name: '', credits: '', feePct: '', badge: '', sort: '0' };
  const [form, setForm] = useState<PackageForm>(empty);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);

  const credits = parseMoneyToCents(form.credits) ?? 0;
  const feeBps = Math.round((Number(form.feePct.replace(',', '.')) || 0) * 100);
  const fee = feeCentsFor(credits, feeBps);
  const valid = form.name.trim().length >= 2 && credits > 0 && feeBps >= 0 && feeBps < 10000;

  const save = async () => {
    if (!valid) return;
    setBusy(true); setMsg(null);
    const body = {
      name: form.name.trim(), amount_cents: credits, fee_bps: feeBps,
      badge: form.badge.trim() || null, sort: Number(form.sort) || 0,
    };
    try {
      if (form.id) await apiPut(`/admin/monetization/packages/${encodeURIComponent(form.id)}`, body);
      else await apiPost('/admin/monetization/packages', body);
      setMsg({ tone: 'green', text: form.id ? 'Pacote atualizado.' : 'Pacote criado.' });
      setForm(empty);
      await reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  const remove = async (p: RechargePackage) => {
    if (!confirm(`Excluir o pacote "${p.name}"? Recargas já feitas não são afetadas.`)) return;
    setBusy(true); setMsg(null);
    try {
      await apiDelete(`/admin/monetization/packages/${encodeURIComponent(p.id)}`);
      setMsg({ tone: 'green', text: 'Pacote excluído.' });
      if (form.id === p.id) setForm(empty);
      await reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <LoadState loading={loading} error={error} onRetry={reload}>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="grid content-start gap-3 sm:grid-cols-2">
          {packages.map((p) => (
            <Card key={p.id} className="relative p-5">
              {p.badge && (
                <span className="absolute -top-3 left-4 rounded-full bg-go-gradient px-2.5 py-1 text-[11px] font-bold text-white">{p.badge}</span>
              )}
              <p className="font-bold">{p.name}</p>
              <p className="mt-1 font-display text-3xl font-extrabold text-brand-orange">{brl(p.amount_cents)}</p>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between"><dt className="text-brand-muted">Taxa inclusa ({pctFromBps(p.fee_bps)})</dt><dd>{brl(p.fee_cents)}</dd></div>
                <div className="flex justify-between"><dt className="text-brand-muted">Receita GO por venda</dt><dd className="font-semibold text-emerald-600">{brl(p.fee_cents)}</dd></div>
                <div className="flex justify-between font-bold"><dt>Saldo p/ lojista</dt><dd>{brl(p.credits_cents)}</dd></div>
              </dl>
              <div className="mt-4 flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setForm({
                  id: p.id, name: p.name, credits: centsToInput(p.amount_cents),
                  feePct: String(p.fee_bps / 100).replace('.', ','), badge: p.badge ?? '', sort: String(p.sort ?? 0),
                })}><Pencil className="h-4 w-4" /> Editar</Button>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => remove(p)}>
                  <Trash2 className="h-4 w-4" /> Excluir
                </Button>
              </div>
            </Card>
          ))}
          {!packages.length && <Card><p className="text-sm text-brand-muted">Nenhum pacote cadastrado. Crie o primeiro ao lado.</p></Card>}
        </div>

        <Card className="h-fit p-5">
          <h3 className="font-display text-lg font-extrabold">{form.id ? 'Editar pacote' : 'Novo pacote'}</h3>
          <div className="mt-4 space-y-3">
            <Field label="Nome"><Input value={form.name} placeholder="Ex.: Pacote Essencial" onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Valor da recarga (R$, taxa inclusa)"><Input inputMode="decimal" value={form.credits} placeholder="200,00" onChange={(e) => setForm({ ...form, credits: e.target.value })} /></Field>
              <Field label="Taxa de serviço (%)"><Input inputMode="decimal" value={form.feePct} placeholder="6,99" onChange={(e) => setForm({ ...form, feePct: e.target.value })} /></Field>
              <Field label="Selo (opcional)"><Input value={form.badge} placeholder="Ex.: Mais vendido" onChange={(e) => setForm({ ...form, badge: e.target.value })} /></Field>
              <Field label="Ordem"><Input type="number" value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value })} /></Field>
            </div>
          </div>
          <div className="mt-4 rounded-2xl bg-brand-black p-4 text-white">
            <p className="text-xs font-semibold uppercase tracking-wide text-white/55">Prévia automática</p>
            <dl className="mt-2 space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-white/60">Lojista paga</dt><dd className="font-bold">{brl(credits)}</dd></div>
              <div className="flex justify-between"><dt className="text-white/60">Taxa inclusa ({pctFromBps(feeBps)})</dt><dd>{brl(fee)}</dd></div>
              <div className="flex justify-between"><dt className="text-white/60">Receita GO</dt><dd className="font-semibold text-emerald-400">{brl(fee)}</dd></div>
              <div className="flex justify-between border-t border-white/10 pt-1.5 font-display text-base font-extrabold">
                <dt>Saldo no lojista</dt><dd>{brl(credits - fee)}</dd>
              </div>
            </dl>
          </div>
          <div className="mt-4 flex gap-2">
            <Button block loading={busy} disabled={!valid} onClick={save}>
              {form.id ? <><Save className="h-4 w-4" /> Salvar pacote</> : <><Plus className="h-4 w-4" /> Criar pacote</>}
            </Button>
            {form.id && <Button variant="outline" onClick={() => setForm(empty)}>Cancelar</Button>}
          </div>
        </Card>
      </div>
    </LoadState>
  );
}

/* ------------------------------------------------------------------ faixas */

interface TierForm { min: string; max: string; feePct: string }

function TiersTab() {
  const { data, loading, error, reload } = useFetch<unknown>('/admin/monetization/tiers');
  const [rows, setRows] = useState<TierForm[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);

  useEffect(() => {
    if (data == null) return;
    const tiers = unwrapList<RechargeTier>(data, 'items', 'tiers');
    setRows(tiers.map((t) => ({
      min: centsToInput(t.min_cents),
      max: t.max_cents == null ? '' : centsToInput(t.max_cents),
      feePct: String(t.fee_bps / 100).replace('.', ','),
    })));
  }, [data]);

  const parsed: RechargeTier[] = (rows ?? []).map((r) => ({
    min_cents: parseMoneyToCents(r.min) ?? -1,
    max_cents: r.max.trim() ? parseMoneyToCents(r.max) : null,
    fee_bps: Math.round((Number(r.feePct.replace(',', '.')) || 0) * 100),
  }));
  const valid = parsed.length > 0 && parsed.every((t) =>
    t.min_cents >= 0 && (t.max_cents == null || t.max_cents >= t.min_cents) && t.fee_bps >= 0 && t.fee_bps < 10000);

  const save = async () => {
    if (!valid) return;
    setBusy(true); setMsg(null);
    try {
      await apiPut('/admin/monetization/tiers', { tiers: parsed });
      setMsg({ tone: 'green', text: 'Faixas de taxa salvas e já valendo para novas recargas.' });
      await reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <LoadState loading={loading} error={error} onRetry={reload}>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Card className="p-5">
        <h3 className="font-display text-lg font-extrabold">Taxa de serviço da recarga personalizada</h3>
        <p className="mt-1 text-sm text-brand-muted">
          Quanto maior o valor recarregado, menor a taxa. Deixe o máximo vazio na última faixa (sem teto).
        </p>
        <div className="mt-4 space-y-3">
          {(rows ?? []).map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2 sm:gap-3">
              <Field label={i === 0 ? 'De (R$)' : undefined}>
                <Input inputMode="decimal" value={r.min} onChange={(e) => setRows(rows!.map((x, j) => j === i ? { ...x, min: e.target.value } : x))} />
              </Field>
              <Field label={i === 0 ? 'Até (R$, vazio = sem teto)' : undefined}>
                <Input inputMode="decimal" value={r.max} placeholder="Sem teto" onChange={(e) => setRows(rows!.map((x, j) => j === i ? { ...x, max: e.target.value } : x))} />
              </Field>
              <Field label={i === 0 ? 'Taxa (%)' : undefined}>
                <Input inputMode="decimal" value={r.feePct} onChange={(e) => setRows(rows!.map((x, j) => j === i ? { ...x, feePct: e.target.value } : x))} />
              </Field>
              <Button variant="danger" size="icon" aria-label="Remover faixa"
                onClick={() => setRows(rows!.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {!rows?.length && <p className="text-sm text-brand-muted">Nenhuma faixa cadastrada.</p>}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setRows([...(rows ?? []), { min: '', max: '', feePct: '' }])}>
            <Plus className="h-4 w-4" /> Adicionar faixa
          </Button>
          <Button loading={busy} disabled={!valid} onClick={save}><Save className="h-4 w-4" /> Salvar faixas</Button>
        </div>
        {!valid && rows?.length ? (
          <p className="mt-3 text-sm font-medium text-red-600">Confira os valores: mínimo válido, máximo maior que o mínimo e taxa entre 0% e menos de 100%.</p>
        ) : null}
      </Card>
    </LoadState>
  );
}

/* ------------------------------------------------------- tabela de distância */

/**
 * Tabela de distância editável. Lê GET /admin/dynamics (pricing vigente) e
 * salva com PUT /admin/dynamics devolvendo a dinâmica atual intacta + o
 * pricing novo (base, distância inclusa, tier1_km, tier1/tier2 por km).
 */
function DistancePricingSection() {
  const [dynamics, setDynamics] = useState<Record<string, number> | null>(null);
  const [form, setForm] = useState<DistancePricingForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const r = await apiGet<{ dynamics: Record<string, number>; pricing: RawPricing | null }>('/admin/dynamics');
      setDynamics(r.dynamics ?? {});
      setForm(formFromPricing(r.pricing));
    } catch (e) { setError(errorMessage(e)); }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const pricing = form ? pricingFromForm(form) : null;
  const save = async () => {
    if (!pricing || dynamics == null) return;
    if (!confirm('Aplicar a nova tabela de distância? Vale para novas cotações; entregas já contratadas mantêm o valor.')) return;
    setBusy(true); setMsg(null);
    try {
      await apiPut('/admin/dynamics', { dynamics, pricing: pricingPayload(pricing) });
      setMsg({ tone: 'green', text: 'Tabela de distância salva e já valendo para novas cotações.' });
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <LoadState loading={loading} error={error} onRetry={load}>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Card className="p-5">
        <h3 className="font-display text-lg font-extrabold">Tabela de distância</h3>
        <p className="mt-1 text-sm text-brand-muted">
          Preço da corrida pela rota real: tarifa mínima até a distância inclusa e km
          adicional cobrado por km iniciado, em duas faixas. É a mesma tabela da
          landing e da cotação do lojista.
        </p>
        <div className="mt-4">
          {form && <DistancePricingFields value={form} onChange={setForm} />}
        </div>
        <Button className="mt-5" size="lg" loading={busy} disabled={!pricing} onClick={save}>
          <Save className="h-5 w-5" /> Salvar tabela de distância
        </Button>
      </Card>
    </LoadState>
  );
}

/* ------------------------------------------------------------------ listas */

function ListTab({ path, emptyText, priority, filter }: {
  path: string; emptyText: string; priority?: string[];
  filter?: (r: Row) => boolean;
}) {
  const { data, loading, error, reload } = useFetch<unknown>(path);
  const all = unwrapList<Row>(data, 'items', 'transactions', 'revenues', 'delinquency', 'audit', 'history');
  const rows = filter ? all.filter(filter) : all;
  const total = data && typeof data === 'object' ? pickNum(asRow(data), ['total_cents', 'amount_cents', 'delinquency_cents']) : null;
  return (
    <LoadState loading={loading} error={error} onRetry={reload}>
      {total != null && (
        <div className="mb-4 w-fit rounded-3xl bg-brand-black px-5 py-4 text-white">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/55">Total no período</p>
          <p className="font-display text-2xl font-extrabold">{brl(total)}</p>
        </div>
      )}
      <GenericTable rows={rows} emptyText={emptyText} priority={priority} />
    </LoadState>
  );
}

const isPayout = (r: Row) =>
  /payout|repasse|courier_payout|withdraw/i.test(`${strOf(r, ['kind', 'type', 'source'])}`);

/* ------------------------------------------------------------------ configurações */

export const MODEL_LABEL: Record<MonetizationModel, string> = {
  commission: '1 · Comissão por entrega',
  subscription: '2 · Assinatura do entregador',
  hybrid: '3 · Híbrido (assinatura + comissão)',
  go: '4 · Modelo GO (assinatura + taxa de recarga)',
};

const MODEL_INFO: { value: MonetizationModel; title: string; text: string; impacts: string[] }[] = [
  {
    value: 'commission', title: '1 · Comissão por entrega',
    text: 'A GO retém um percentual de cada corrida. Sem mensalidade do entregador.',
    impacts: [
      'Entregadores deixam de pagar mensalidade e passam a receber o frete menos a comissão configurada.',
      'Assinaturas e período grátis deixam de valer para novos chamados.',
      'A receita da GO passa a vir da comissão por entrega.',
    ],
  },
  {
    value: 'subscription', title: '2 · Assinatura do entregador',
    text: 'Mensalidade fixa do entregador; 100% do frete é dele. Cadastro grátis, chamados só com assinatura.',
    impacts: [
      'Entregador só recebe chamados com assinatura ativa ou no período grátis.',
      'Sem comissão por corrida: 100% do frete fica com o entregador.',
      'A receita da GO passa a vir das mensalidades.',
    ],
  },
  {
    value: 'hybrid', title: '3 · Híbrido',
    text: 'Assinatura do entregador + comissão reduzida por entrega.',
    impacts: [
      'Entregador paga mensalidade e também a comissão configurada em cada corrida.',
      'Chamados só com assinatura ativa ou no período grátis.',
      'Receita da GO: mensalidades + comissão.',
    ],
  },
  {
    value: 'go', title: '4 · Modelo GO',
    text: 'Assinatura do entregador (100% do frete dele) + taxa de serviço na recarga de créditos do lojista.',
    impacts: [
      'Entregador: mensalidade, 100% do frete, sem comissão. Cadastro grátis; chamados só com assinatura.',
      'Lojista: sem mensalidade; recarga de créditos com taxa transparente (menor nas recargas maiores).',
      'Receita da GO: mensalidades + taxas de recarga.',
    ],
  },
];

const TOGGLES: { key: keyof MonetizationConfig['toggles']; label: string; hint: string }[] = [
  { key: 'subscriptions', label: 'Assinaturas do entregador', hint: 'Mensalidade para receber chamados' },
  { key: 'commission', label: 'Comissão por entrega', hint: 'Percentual retido de cada corrida' },
  { key: 'recharge_fee', label: 'Taxa de recarga do lojista', hint: 'Taxa de serviço ao adicionar créditos' },
  { key: 'trial', label: 'Período grátis', hint: 'Dias grátis para entregador novo aprovado' },
  { key: 'coupons', label: 'Cupons', hint: 'Cupons de desconto na plataforma' },
  { key: 'bonuses', label: 'Bônus e desafios', hint: 'Bônus lançados para entregadores' },
  { key: 'auto_renew', label: 'Renovação automática', hint: 'Cobrança automática no vencimento' },
  { key: 'delinquency_block', label: 'Bloqueio por inadimplência', hint: 'Vencida a assinatura, param os chamados' },
];

function ConfigTab() {
  const { data, loading, error, reload } = useFetch<MonetizationConfig>('/admin/monetization/config');
  const [form, setForm] = useState<MonetizationConfig | null>(null);
  const [pendingModel, setPendingModel] = useState<MonetizationModel | null>(null);
  const [restoreReason, setRestoreReason] = useState('');
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [busy, setBusy] = useState<'save' | 'restore' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);

  useEffect(() => { if (data) setForm(data); }, [data]);

  if (loading || error || !form) {
    return <LoadState loading={loading} error={error} onRetry={reload}><span /></LoadState>;
  }

  const set = (patch: Partial<MonetizationConfig>) => setForm({ ...form, ...patch });
  const moneyField = (
    label: string, cents: number, onCents: (c: number) => void, hint?: string,
  ) => (
    <Field label={label} hint={hint}>
      <Input inputMode="decimal" value={centsToInput(cents)}
        onChange={(e) => onCents(parseMoneyToCents(e.target.value) ?? 0)} />
    </Field>
  );

  const valid =
    form.subscription_price_cents >= 0 &&
    (!form.trial_enabled || form.trial_days >= 1) &&
    form.grace_days >= 0 &&
    form.commission_bps >= 0 && form.commission_bps <= 10000 &&
    form.custom_min_cents >= 0 && form.custom_max_cents >= form.custom_min_cents;

  const save = async () => {
    if (!valid) return;
    setBusy('save'); setMsg(null);
    try {
      const saved = await apiPut<MonetizationConfig>('/admin/monetization/config', form);
      setForm(saved && typeof saved === 'object' && 'model' in saved ? saved : form);
      setMsg({ tone: 'green', text: 'Configurações de monetização salvas e já valendo.' });
      await reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const restore = async () => {
    if (restoreReason.trim().length < 3) {
      setMsg({ tone: 'red', text: 'Informe o motivo para restaurar o modelo anterior.' });
      return;
    }
    setBusy('restore'); setMsg(null);
    try {
      await apiPost('/admin/monetization/restore-previous', { reason: restoreReason.trim() });
      setMsg({ tone: 'green', text: 'Modelo anterior restaurado.' });
      setConfirmRestore(false); setRestoreReason('');
      await reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const pending = MODEL_INFO.find((m) => m.value === pendingModel);

  return (
    <div className="space-y-5">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <Card className="p-5">
        <h3 className="font-display text-lg font-extrabold">Modelo de monetização</h3>
        <p className="mt-1 text-sm text-brand-muted">
          Trocar de modelo pede confirmação com o resumo dos impactos antes de aplicar. Nada muda até você salvar.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" role="radiogroup" aria-label="Modelo de monetização">
          {MODEL_INFO.map((m) => {
            const active = form.model === m.value;
            return (
              <button key={m.value} type="button" role="radio" aria-checked={active}
                onClick={() => { if (!active) setPendingModel(m.value); }}
                className={cn('rounded-3xl border-2 p-4 text-left transition',
                  active ? 'border-brand-orange bg-orange-50/60 ring-4 ring-brand-orange/15' : 'border-black/5 bg-white hover:border-brand-orange/40')}>
                <span className="flex items-center justify-between gap-2">
                  <span className="font-display font-extrabold">{m.title}</span>
                  {active && <Badge tone="orange">Atual</Badge>}
                </span>
                <span className="mt-1.5 block text-sm leading-relaxed text-brand-muted">{m.text}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="font-display text-lg font-extrabold">Valores e prazos</h3>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {moneyField('Mensalidade do entregador (R$/mês)', form.subscription_price_cents,
              (c) => set({ subscription_price_cents: c }))}
            <Field label="Comissão por entrega (%)">
              <Input inputMode="decimal" value={String(form.commission_bps / 100).replace('.', ',')}
                onChange={(e) => set({ commission_bps: Math.round((Number(e.target.value.replace(',', '.')) || 0) * 100) })} />
            </Field>
            <Field label="Dias grátis do entregador"
              hint="De 1 dia até quantos você decidir (30 é só o padrão inicial). Vale para novos aprovados.">
              <Input type="number" min={1} step={1} value={form.trial_days}
                disabled={!form.trial_enabled}
                onChange={(e) => set({ trial_days: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
            </Field>
            <Field label="Tolerância após o vencimento (dias)"
              hint="Dias extras recebendo chamados antes do bloqueio.">
              <Input type="number" min={0} step={1} value={form.grace_days}
                onChange={(e) => set({ grace_days: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
            </Field>
            {moneyField('Recarga personalizada mínima (R$)', form.custom_min_cents,
              (c) => set({ custom_min_cents: c }))}
            {moneyField('Recarga personalizada máxima (R$)', form.custom_max_cents,
              (c) => set({ custom_max_cents: c }))}
          </div>
          <label className="mt-5 flex cursor-pointer items-center gap-3 text-sm font-semibold">
            <input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={form.trial_enabled}
              onChange={(e) => set({
                trial_enabled: e.target.checked,
                toggles: { ...form.toggles, trial: e.target.checked },
              })} />
            Período grátis ligado ({form.trial_days} {form.trial_days === 1 ? 'dia' : 'dias'} para entregador novo)
          </label>
          <p className="mt-2 text-xs text-brand-muted">
            Desligado: o entregador novo já precisa da assinatura ativa para receber chamados
            (o cadastro continua gratuito). Quem já está no período grátis mantém o prazo dele.
          </p>
        </Card>

        <Card className="p-5">
          <h3 className="font-display text-lg font-extrabold">Liga / desliga</h3>
          <div className="mt-3 divide-y divide-black/5">
            {TOGGLES.map((t) => (
              <label key={t.key} className="flex cursor-pointer items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{t.label}</span>
                  <span className="block text-xs text-brand-muted">{t.hint}</span>
                </span>
                <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-orange"
                  checked={!!form.toggles?.[t.key]}
                  onChange={(e) => set({
                    toggles: { ...form.toggles, [t.key]: e.target.checked },
                    ...(t.key === 'trial' ? { trial_enabled: e.target.checked } : {}),
                  })} />
              </label>
            ))}
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" loading={busy === 'save'} disabled={!valid} onClick={save}>
          <Save className="h-5 w-5" /> Salvar configurações
        </Button>
        {!valid && (
          <p className="text-sm font-medium text-red-600">
            Confira: dias grátis a partir de 1 (quando ligado), comissão entre 0% e 100% e recarga máxima maior que a mínima.
          </p>
        )}
      </div>

      <Card className="border-2 border-dashed border-black/10 p-5">
        <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
          <RotateCcw className="h-5 w-5 text-brand-orange" /> Restaurar modelo anterior
        </h3>
        {form.has_previous ? (
          <>
            <p className="mt-1 text-sm text-brand-muted">
              Volta exatamente à configuração anterior à última troca (modelo, valores e liga/desliga).
            </p>
            {!confirmRestore ? (
              <Button variant="outline" className="mt-4" onClick={() => setConfirmRestore(true)}>
                Restaurar modelo anterior
              </Button>
            ) : (
              <div className="mt-4 grid max-w-xl gap-3">
                <Field label="Motivo da restauração (obrigatório)">
                  <Input value={restoreReason} onChange={(e) => setRestoreReason(e.target.value)}
                    placeholder="Ex.: voltar ao modelo anterior por decisão comercial" />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button variant="dark" loading={busy === 'restore'} onClick={restore}>
                    Confirmar restauração
                  </Button>
                  <Button variant="outline" onClick={() => setConfirmRestore(false)}>Cancelar</Button>
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="mt-1 text-sm text-brand-muted">
            Ainda não há modelo anterior para restaurar — ele aparece depois da primeira troca de configuração.
          </p>
        )}
      </Card>

      {pending && (
        <div className="fixed inset-0 z-50 grid place-items-end overflow-y-auto bg-black/60 px-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] sm:place-items-center"
          role="dialog" aria-modal="true" aria-label="Confirmar troca de modelo">
          <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="font-display text-xl font-extrabold">Trocar para {pending.title}?</h3>
            <p className="mt-1 text-sm text-brand-muted">Resumo dos impactos antes de trocar:</p>
            <ul className="mt-3 space-y-2 text-sm">
              {pending.impacts.map((i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-orange" />{i}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-brand-muted">
              A troca só vale depois de tocar em “Salvar configurações”. A configuração atual fica
              guardada para o botão “Restaurar modelo anterior”.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button onClick={() => { set({ model: pending.value }); setPendingModel(null); }}>
                Confirmar troca de modelo
              </Button>
              <Button variant="outline" onClick={() => setPendingModel(null)}>Cancelar</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ página */

/**
 * Configurações Financeiras: mensalidade/modelo, pacotes de recarga, taxas
 * de recarga e tabela de distância numa aba só, reaproveitando as seções
 * existentes (sem telas duplicadas).
 */
function FinanceSettingsTab() {
  const section = (title: string, text: string, body: ReactNode) => (
    <section aria-label={title}>
      <h2 className="font-display text-xl font-extrabold">{title}</h2>
      <p className="mb-4 mt-0.5 text-sm text-brand-muted">{text}</p>
      {body}
    </section>
  );
  return (
    <div className="space-y-10">
      {section('Recebimento InfinitePay',
        'Status da conexão, liga/desliga de recargas e assinatura, teste de conexão e pagamentos recentes.',
        <InfinitePayCard />)}
      {section('Mensalidade do entregador e modelo',
        'Valor da assinatura, dias grátis, modelo de monetização e liga/desliga.',
        <ConfigTab />)}
      {section('Pacotes de recarga do lojista',
        'Valor pago, taxa inclusa, saldo que entra e selos (ex.: RECOMENDADO, MELHOR CUSTO-BENEFÍCIO).',
        <PackagesTab />)}
      {section('Taxas de recarga',
        'Taxa de serviço da recarga personalizada, por faixa de valor.',
        <TiersTab />)}
      {section('Tabela de distância',
        'Tarifa mínima e valor por km iniciado nas duas faixas de distância.',
        <DistancePricingSection />)}
    </div>
  );
}

const TABS = [
  { value: 'overview', label: 'Visão geral' },
  { value: 'finance', label: 'Configurações Financeiras' },
  { value: 'subscriptions', label: 'Assinaturas' },
  { value: 'revenues', label: 'Receitas' },
  { value: 'transactions', label: 'Transações' },
  { value: 'payouts', label: 'Repasses' },
  { value: 'delinquency', label: 'Inadimplência' },
  { value: 'audit', label: 'Histórico de alterações' },
] as const;
type Tab = typeof TABS[number]['value'];

export default function AdminMonetization() {
  const [tab, setTab] = useState<Tab>('overview');
  const today = isoDay(new Date());
  const [filters, setFilters] = useState<Filters>({
    preset: 'month', from: today.slice(0, 8) + '01', to: today, city: '', merchantId: '', courierId: '',
  });
  const q = filterQuery(filters);
  const showFilters = ['overview', 'revenues', 'transactions', 'payouts', 'delinquency'].includes(tab);

  return (
    <AdminPage title="Configurações Financeiras"
      subtitle="Mensalidade do entregador, pacotes e taxas de recarga do lojista, tabela de distância e receitas da GO — só Super Admin.">
      <div className="no-scrollbar -mx-1 mb-5 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Seções financeiras">
        {TABS.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={tab === t.value}
            onClick={() => setTab(t.value)}
            className={cn('whitespace-nowrap rounded-2xl px-4 py-2.5 text-sm font-bold transition',
              tab === t.value ? 'bg-go-gradient text-white shadow-lift' : 'bg-white text-brand-muted shadow-soft hover:text-brand-black')}>
            {t.label}
          </button>
        ))}
      </div>

      {showFilters && <FilterBar f={filters} setF={setFilters} />}

      {tab === 'overview' && <OverviewTab filters={filters} />}
      {tab === 'finance' && <FinanceSettingsTab />}
      {tab === 'subscriptions' && <SubscriptionsTab />}
      {tab === 'revenues' && (
        <ListTab path={`/admin/monetization/revenues${q}`}
          emptyText="Nenhuma receita retornada pela API no período."
          priority={['created_at', 'source', 'kind', 'description', 'amount_cents', 'status']} />
      )}
      {tab === 'transactions' && (
        <ListTab path={`/admin/monetization/transactions${q}`}
          emptyText="Nenhuma transação retornada pela API no período."
          priority={['created_at', 'kind', 'source', 'method', 'status', 'amount_cents']} />
      )}
      {tab === 'payouts' && (
        <ListTab path={`/admin/monetization/transactions${q}`} filter={isPayout}
          emptyText="Nenhum repasse a entregadores no período (filtrado das transações da API)."
          priority={['created_at', 'courier_name', 'kind', 'method', 'status', 'amount_cents']} />
      )}
      {tab === 'delinquency' && (
        <ListTab path={`/admin/monetization/delinquency${q}`}
          emptyText="Nenhum entregador inadimplente no período. 🎉"
          priority={['courier_name', 'email', 'city', 'next_due_at', 'days_overdue', 'amount_cents', 'price_cents']} />
      )}
      {tab === 'audit' && (
        <ListTab path="/admin/monetization/audit"
          emptyText="Nenhuma alteração registrada ainda."
          priority={['created_at', 'actor_name', 'action', 'entity', 'reason', 'changes']} />
      )}

      <p className="mt-6 flex items-center gap-2 text-xs text-brand-muted">
        <Coins className="h-4 w-4 text-brand-orange" />
        Todos os valores vêm da API em tempo real — nenhum número é estimado no painel.
        <Landmark className="ml-2 h-4 w-4 text-brand-orange" />
        <Wallet className="h-4 w-4 text-brand-orange" />
        <History className="h-4 w-4 text-brand-orange" />
      </p>
    </AdminPage>
  );
}
