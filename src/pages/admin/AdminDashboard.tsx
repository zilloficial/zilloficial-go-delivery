import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { AlertTriangle, Bike, Clock, Package, Radar, Store, TrendingUp, Wallet } from 'lucide-react';
import { MapView, type MapMarker } from '@/components/map/MapView';
import { Skeleton } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl } from '@/lib/format';
import { useAdmin } from '@/hooks/useAdmin';
import { AdminPage } from './AdminLayout';

interface Dash {
  deliveries_today: number; active_now: number; searching_now: number; gmv_today: number; gmv_month: number; revenue_today: number;
  revenue_month: number; discounts_month: number; couriers_online: number; couriers_pending: number; couriers_total: number;
  merchants_total: number; refunds_pending: number; series: { day: string; deliveries: number; revenue: number }[];
}
interface Online { courier_id: string; full_name: string; lat: number; lng: number; recorded_at: string; busy: boolean }

function Kpi({ icon, label, value, hint, to }: { icon: React.ReactNode; label: string; value: React.ReactNode; hint?: string; to?: string }) {
  const body = (
    <div className="card h-full p-4 transition hover:shadow-lift">
      <div className="flex items-center gap-2 text-xs font-semibold text-brand-muted"><span className="text-brand-orange">{icon}</span>{label}</div>
      <p className="mt-2 font-display text-2xl font-extrabold">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-brand-muted">{hint}</p>}
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

export default function AdminDashboard() {
  const { can } = useAdmin();
  const [d, setD] = useState<Dash | null>(null);
  const [online, setOnline] = useState<Online[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Cuiaba';
    const load = () => {
      apiGet<Dash>(`/admin/dashboard?tz=${encodeURIComponent(tz)}`).then(setD).catch((e) => setErr(errorMessage(e)));
      if (can('couriers')) apiGet<{ couriers: Online[] }>('/admin/online-couriers').then((r) => setOnline(r.couriers)).catch(() => undefined);
    };
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const center = online[0] ? { lat: online[0].lat, lng: online[0].lng } : { lat: -12.545, lng: -55.711 };
  const markers: MapMarker[] = online.map((o) => ({ id: o.courier_id, kind: 'courier', position: { lat: o.lat, lng: o.lng } }));

  return (
    <AdminPage title="Visão geral" subtitle="Atualiza a cada 30 segundos">
      {err && <p className="text-sm text-red-600">{err}</p>}
      {!d ? <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi icon={<Package className="h-4 w-4" />} label="Entregas hoje" value={d.deliveries_today} to="/admin/entregas" />
            <Kpi icon={<Radar className="h-4 w-4" />} label="Em andamento" value={d.active_now} hint={`${d.searching_now} procurando entregador`} to="/admin/entregas" />
            <Kpi icon={<Wallet className="h-4 w-4" />} label="Faturado hoje" value={brl(d.gmv_today)} hint={`Mês: ${brl(d.gmv_month)}`} />
            <Kpi icon={<TrendingUp className="h-4 w-4" />} label="Receita GO hoje" value={brl(d.revenue_today)} hint={`Mês: ${brl(d.revenue_month)} · descontos ${brl(d.discounts_month)}`} />
            <Kpi icon={<Bike className="h-4 w-4" />} label="Motoboys online" value={d.couriers_online} hint={`${d.couriers_total} aprovados`} to="/admin/motoboys" />
            <Kpi icon={<Clock className="h-4 w-4" />} label="Aguardando aprovação" value={d.couriers_pending} to="/admin/motoboys" />
            <Kpi icon={<Store className="h-4 w-4" />} label="Lojistas" value={d.merchants_total} to="/admin/lojistas" />
            <Kpi icon={<AlertTriangle className="h-4 w-4" />} label="Estornos pendentes" value={d.refunds_pending} to="/admin/financeiro" />
          </div>
          <div className="mt-6 grid gap-4 lg:grid-cols-[1.2fr_1fr]">
            <div className="card p-5">
              <h2 className="font-bold">Entregas concluídas · 14 dias</h2>
              <div className="mt-3 h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={d.series.map((s) => ({ ...s, label: new Date(s.day + 'T12:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) }))}>
                    <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(v: number, k: string) => (k === 'revenue' ? brl(v) : v)} labelFormatter={(l) => `Dia ${l}`} />
                    <Bar dataKey="deliveries" name="Entregas" fill="#FF6000" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            {can('couriers') && (
              <div className="card overflow-hidden p-0">
                <div className="flex items-center justify-between p-4"><h2 className="font-bold">Motoboys online agora</h2><span className="text-sm text-brand-muted">{online.length}</span></div>
                <MapView center={center} zoom={12} markers={markers} fit={markers.length > 1} className="h-64" />
              </div>
            )}
          </div>
        </>
      )}
    </AdminPage>
  );
}
