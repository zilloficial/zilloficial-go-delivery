import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { ArrowDownLeft, ArrowUpRight, Clock, Hourglass, Landmark, Package, Star } from 'lucide-react';
import { BottomNav, courierNav, Page } from '@/components/layout';
import { CourierHero, fmtDuration } from './ui';
import { EmptyState } from '@/components/brand';
import { Badge, Chips, Skeleton, Stat } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { fetchTodayStats, useCourier, type TodayStats } from '@/hooks/useCourier';
import { useCapabilities } from '@/hooks/useCapabilities';
import { brl, dateTime } from '@/lib/format';

interface Tx { id: string; kind: string; amount_cents: number; created_at: string; description: string | null; available_at: string | null; released_at: string | null }
interface Payout { id: string; period_start: string; period_end: string; amount_cents: number; status: string; created_at: string; error: string | null }
type Range = '7d' | '30d' | '12w';

const KIND: Record<string, { label: string; sign: 1 | -1 | 0 }> = {
  courier_earning: { label: 'Ganho de entrega', sign: 1 }, earning_release: { label: 'Saldo liberado', sign: 0 },
  payout: { label: 'Repasse via Pix', sign: -1 }, payout_reversal: { label: 'Repasse devolvido', sign: 1 },
};

export default function CourierEarnings() {
  const { profile } = useAuth();
  const { wallet } = useCourier();
  const { caps } = useCapabilities();
  const [txs, setTxs] = useState<Tx[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState<Range>('7d');
  const [today, setToday] = useState<TodayStats | null>(null);
  useEffect(() => { fetchTodayStats().then(setToday); }, []);

  useEffect(() => {
    if (!profile) return;
    apiGet<{ transactions: Tx[]; payouts: Payout[] }>('/courier/me/earnings')
      .then((data) => { setTxs(data.transactions ?? []); setPayouts(data.payouts ?? []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [profile]);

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
  return (
    <div className="min-h-dvh bg-white">
      <CourierHero title="Meus ganhos" subtitle={caps && !caps.payouts ? 'Repasses automáticos aguardando configuração' : 'Repasse semanal via Pix'}>
        <p className="text-sm text-white/60">Total da semana</p>
        <p className="font-display text-4xl font-extrabold text-brand-yellow">{brl(sumSince(startWeek))}</p>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-2xl bg-white/10 p-3">
            <p className="text-xs text-white/60">Saldo disponível</p>
            <p className="font-display text-lg font-extrabold">{brl(wallet?.available_cents)}</p>
          </div>
          <div className="rounded-2xl bg-white/10 p-3">
            <p className="flex items-center gap-1 text-xs text-white/60"><Hourglass className="h-3.5 w-3.5 text-brand-yellow" />Pendente</p>
            <p className="font-display text-lg font-extrabold">{brl(wallet?.pending_cents)}</p>
          </div>
        </div>
      </CourierHero>
      <Page className="pt-4">
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Hoje" value={brl(sumSince(startDay))} />
          <Stat label="Semana" value={brl(sumSince(startWeek))} />
          <Stat label="Mês" value={brl(sumSince(startMonth))} />
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Stat label="Entregas na semana" value={weekCount} icon={<Package className="h-3.5 w-3.5 text-brand-orange" />} />
          <Stat label="Online hoje" value={fmtDuration(today?.online_seconds ?? 0)} icon={<Clock className="h-3.5 w-3.5 text-brand-orange" />} />
          <Stat label="Avaliação" value="Em breve" icon={<Star className="h-3.5 w-3.5 text-brand-orange" />} />
        </div>
        <p className="mt-2 text-xs text-brand-muted">{earnings.filter((t) => new Date(t.created_at) >= startMonth).length} entregas realizadas no mês</p>

        <div className="card mt-5 p-4">
          <div className="mb-3 flex items-center justify-between"><h2 className="font-bold">Ganhos por dia</h2>
            <Chips value={range} onChange={setRange} options={[{ value: '7d', label: '7 dias' }, { value: '30d', label: '30 dias' }, { value: '12w', label: '12 sem.' }]} /></div>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart}>
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} interval="preserveStartEnd" />
                <Tooltip formatter={(v: number) => brl(Math.round(v * 100))} cursor={{ fill: 'rgba(255,96,0,0.06)' }} />
                <Bar dataKey="value" radius={[8, 8, 0, 0]}>
                {chart.map((_, i) => <Cell key={i} fill={i === chart.length - 1 ? '#101010' : '#FF6000'} />)}
              </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <h2 className="mb-2 mt-6 text-lg font-bold">Repasses</h2>
        {payouts.length === 0 ? <p className="text-sm text-brand-muted">Nenhum repasse realizado ainda.</p> : (
          <div className="card divide-y divide-black/5 p-2">
            {payouts.map((p) => (
              <div key={p.id} className="flex items-center gap-3 p-3">
                <Landmark className="h-5 w-5 text-brand-muted" />
                <div className="flex-1"><p className="font-semibold">{new Date(p.period_start + 'T12:00').toLocaleDateString('pt-BR')} a {new Date(p.period_end + 'T12:00').toLocaleDateString('pt-BR')}</p>
                  <Badge tone={p.status === 'done' ? 'green' : p.status === 'failed' ? 'red' : 'yellow'}>{{ done: 'Pago', failed: 'Falhou', processing: 'Processando', scheduled: 'Agendado' }[p.status]}</Badge></div>
                <p className="font-display font-bold">{brl(p.amount_cents)}</p>
              </div>
            ))}
          </div>
        )}

        <h2 className="mb-2 mt-6 text-lg font-bold">Extrato</h2>
        {loading ? <Skeleton className="h-40" /> : txs.length === 0 ? <EmptyState title="Sem movimentações" text="Seus ganhos aparecem aqui após cada entrega." /> : (
          <div className="card divide-y divide-black/5 p-2">
            {txs.map((t) => {
              const k = KIND[t.kind] ?? { label: t.kind, sign: 0 };
              return (
                <div key={t.id} className="flex items-center gap-3 p-3">
                  <div className={`grid h-10 w-10 place-items-center rounded-xl ${k.sign >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-orange-50 text-brand-orange'}`}>
                    {k.sign >= 0 ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{k.label}</p>
                    <p className="text-xs text-brand-muted">{t.description} · {dateTime(t.created_at)}</p>
                    {t.kind === 'courier_earning' && !t.released_at && t.available_at && <p className="text-[11px] text-amber-700">Libera em {dateTime(t.available_at)}</p>}
                  </div>
                  <p className={`font-display font-bold ${k.sign < 0 ? 'text-brand-orange' : ''}`}>{k.sign < 0 ? '−' : k.sign > 0 ? '+' : ''}{brl(t.amount_cents)}</p>
                </div>
              );
            })}
          </div>
        )}
      </Page>
      <BottomNav items={courierNav} />
    </div>
  );
}
