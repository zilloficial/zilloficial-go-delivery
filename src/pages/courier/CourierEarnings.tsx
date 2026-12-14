import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { ArrowDownLeft, ArrowUpRight, Hourglass, Landmark } from 'lucide-react';
import { BottomNav, courierNav, Page, PageHeader } from '@/components/layout';
import { EmptyState } from '@/components/brand';
import { Badge, Chips, Skeleton, Stat } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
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

  useEffect(() => {
    if (!profile) return;
    const since = new Date(); since.setDate(since.getDate() - 120);
    Promise.all([
      supabase.from('financial_transactions').select('id, kind, amount_cents, created_at, description, available_at, released_at')
        .eq('courier_id', profile.id).gte('created_at', since.toISOString()).order('created_at', { ascending: false }).limit(1000),
      supabase.from('payouts').select('*').eq('courier_id', profile.id).order('created_at', { ascending: false }).limit(50),
    ]).then(([t, p]) => { setTxs((t.data as Tx[]) ?? []); setPayouts((p.data as Payout[]) ?? []); setLoading(false); });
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

  return (
    <div className="min-h-dvh bg-white">
      <PageHeader title="Ganhos" subtitle={caps && !caps.payouts ? 'Repasses automáticos aguardando configuração' : 'Repasse semanal via Pix'} />
      <Page>
        <div className="rounded-[2rem] bg-brand-black p-6 text-white">
          <p className="text-sm text-white/60">Saldo disponível</p>
          <p className="font-display text-4xl font-extrabold">{brl(wallet?.available_cents)}</p>
          <div className="mt-4 flex items-center gap-2 text-sm text-white/70"><Hourglass className="h-4 w-4 text-brand-yellow" />Pendente de liberação: <b className="text-white">{brl(wallet?.pending_cents)}</b></div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-3">
          <Stat label="Hoje" value={brl(sumSince(startDay))} />
          <Stat label="Semana" value={brl(sumSince(startWeek))} />
          <Stat label="Mês" value={brl(sumSince(startMonth))} />
        </div>
        <p className="mt-2 text-xs text-brand-muted">{earnings.filter((t) => new Date(t.created_at) >= startMonth).length} entregas realizadas no mês</p>

        <div className="card mt-5 p-4">
          <div className="mb-3 flex items-center justify-between"><h2 className="font-bold">Ganhos por período</h2>
            <Chips value={range} onChange={setRange} options={[{ value: '7d', label: '7 dias' }, { value: '30d', label: '30 dias' }, { value: '12w', label: '12 sem.' }]} /></div>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart}>
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} interval="preserveStartEnd" />
                <Tooltip formatter={(v: number) => brl(Math.round(v * 100))} cursor={{ fill: 'rgba(255,96,0,0.06)' }} />
                <Bar dataKey="value" fill="#FF6000" radius={[8, 8, 0, 0]} />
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
