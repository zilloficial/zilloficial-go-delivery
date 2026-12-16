import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import {
  AlertTriangle, Bell, Bike, Clock, Package, Radar, Search, Store, TrendingUp, Wallet,
} from 'lucide-react';
import { CourierLegend, MapView, type MapMarker } from '@/components/map/MapView';
import { useZones } from '@/hooks/useZones';
import { Skeleton } from '@/components/ui';
import { Pagination, usePagination } from '@/components/Pagination';
import { apiGet } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, STATUS_LABEL } from '@/lib/format';
import { normalizeCourierMap, type CourierMapData } from '@/lib/courierMap';
import { useAuth } from '@/context/AuthProvider';
import { useAdmin } from '@/hooks/useAdmin';

interface Dash {
  deliveries_today: number; active_now: number; searching_now: number; gmv_today: number; gmv_month: number; revenue_today: number;
  revenue_month: number; couriers_online: number; couriers_pending: number; couriers_total: number;
  merchants_total: number; refunds_pending: number; series: { day: string; deliveries: number; revenue: number }[];
}
interface Recent { id: string; code: string; status: string; created_at: string; pickup_name: string; recipient_name: string; price_total_cents: number; courier_name: string | null }

function Kpi({ icon, label, value, hint, to }: { icon: React.ReactNode; label: string; value: React.ReactNode; hint?: string; to?: string }) {
  const body = (
    <div className="h-full rounded-[1.75rem] bg-white p-5 shadow-soft ring-1 ring-black/5 transition hover:shadow-lift">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold uppercase tracking-wide text-brand-muted">{label}</p>
        <span className="grid h-9 w-9 place-items-center rounded-full bg-brand-orange/10 text-brand-orange">{icon}</span>
      </div>
      <p className="mt-2 font-display text-3xl font-extrabold">{value}</p>
      {hint && <p className="mt-1 text-xs text-brand-muted">{hint}</p>}
    </div>
  );
  return to ? <Link to={to} className="block h-full">{body}</Link> : body;
}

export default function AdminDashboard() {
  const { profile } = useAuth();
  const { can, info } = useAdmin();
  const [d, setD] = useState<Dash | null>(null);
  const [mapData, setMapData] = useState<CourierMapData>({ points: [], available: [], busy: [], offline: [], offlineCount: 0 });
  const [recent, setRecent] = useState<Recent[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const zones = useZones();

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Cuiaba';
    const load = () => {
      apiGet<Dash>(`/admin/dashboard?tz=${encodeURIComponent(tz)}`).then(setD).catch((e) => setErr(errorMessage(e)));
      if (can('couriers')) apiGet<unknown>('/admin/online-couriers').then((r) => setMapData(normalizeCourierMap(r))).catch(() => undefined);
      if (can('deliveries')) apiGet<{ deliveries: Recent[] }>('/admin/deliveries?limit=8').then((r) => setRecent(r.deliveries)).catch(() => undefined);
    };
    load();
    const t = setInterval(load, 30000);
    // Mapa de motoboys em tempo real (offline em vermelho, última posição), sem recarregar a página.
    const onlineTick = () => {
      if (can('couriers')) apiGet<unknown>('/admin/online-couriers').then((r) => setMapData(normalizeCourierMap(r))).catch(() => undefined);
    };
    const tOnline = setInterval(onlineTick, 10000);
    return () => { clearInterval(t); clearInterval(tOnline); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const online = [...mapData.available, ...mapData.busy];
  const center = mapData.points[0] ? { lat: mapData.points[0].lat, lng: mapData.points[0].lng } : { lat: -12.545, lng: -55.711 };
  const markers: MapMarker[] = mapData.points.map((o) => ({
    id: o.id,
    kind: o.status === 'offline' ? 'courier-offline' : o.status === 'busy' ? 'courier-busy' : 'courier-available',
    position: { lat: o.lat, lng: o.lng },
    title: o.status === 'offline'
      ? `${o.name} · Offline · última posição conhecida${o.lastSeenAt ? ` · atualizado ${dateTime(o.lastSeenAt)}` : ''}`
      : `${o.name} · ${o.status === 'busy' ? 'Ocupado' : 'Disponível'}`,
  }));
  const series = useMemo(() => (d?.series ?? []).map((s) => ({
    ...s, label: new Date(s.day + 'T12:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
  })), [d]);
  const weekDeliveries = series.slice(-7).reduce((s, x) => s + x.deliveries, 0);
  const weekRevenue = series.slice(-7).reduce((s, x) => s + x.revenue, 0);
  const filtered = recent.filter((r) => !q
    || `${r.code} ${r.pickup_name} ${r.recipient_name} ${r.courier_name ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const recentPage = usePagination(filtered, [q]);
  const firstName = profile?.full_name?.split(' ')[0] ?? 'Super Admin';
  const attention = d ? d.couriers_pending + d.refunds_pending + d.searching_now : 0;

  return (
    <div className="mx-auto max-w-[1400px]">
      {/* topo: busca + alertas (layout da referência) */}
      <div className="mb-5 flex items-center gap-3">
        <label className="flex h-12 max-w-md flex-1 items-center gap-2 rounded-full bg-white px-4 shadow-soft ring-1 ring-black/5">
          <Search className="h-4 w-4 shrink-0 text-brand-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar entrega, loja, cliente ou motoboy…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-brand-muted/70" />
        </label>
        <Link to="/admin/avisos" aria-label="Avisos" className="relative grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white shadow-soft ring-1 ring-black/5">
          <Bell className="h-5 w-5" />
          {attention > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-brand-orange px-1 text-[11px] font-bold text-white">{attention}</span>}
        </Link>
        <span className="hidden shrink-0 rounded-full bg-brand-black px-4 py-2 text-xs font-bold text-white sm:block">
          {info?.is_superadmin ? 'Super Admin' : 'Equipe'} · atualiza a cada 30s
        </span>
      </div>

      {err && <p className="mb-4 text-sm text-red-600">{err}</p>}
      {!d ? (
        <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
          <div className="space-y-4"><Skeleton className="h-36 rounded-[2rem]" /><div className="grid grid-cols-2 gap-4 md:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-[1.75rem]" />)}</div></div>
          <Skeleton className="h-[520px] rounded-[2rem]" />
        </div>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[1fr_340px]">
          <div className="min-w-0">
            {/* banner de boas-vindas */}
            <section className="relative overflow-hidden rounded-[2rem] bg-brand-black p-6 text-white md:p-8">
              <div className="absolute -right-16 -top-24 h-64 w-64 rounded-full bg-go-gradient opacity-30 blur-2xl" />
              <div className="relative">
                <h1 className="font-display text-2xl font-extrabold md:text-3xl">Olá, {firstName}! 👋</h1>
                <p className="mt-1 text-sm text-white/70">
                  Hoje: <b className="text-white">{d.deliveries_today} entregas</b> · {d.active_now} em andamento ·{' '}
                  <b className="text-white">{brl(d.revenue_today)}</b> de receita GO · {d.couriers_online} motoboys online.
                </p>
                <div className="mt-5 flex flex-wrap gap-2">
                  <Link to="/admin/entregas" className="rounded-full bg-brand-orange px-4 py-2 text-sm font-bold text-white">Ver entregas</Link>
                  <Link to="/admin/motoboys" className="rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white hover:bg-white/20">
                    {d.couriers_pending > 0 ? `${d.couriers_pending} cadastro${d.couriers_pending > 1 ? 's' : ''} aguardando revisão` : 'Motoboys'}
                  </Link>
                </div>
              </div>
            </section>

            {/* grade de cards */}
            <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Kpi icon={<Package className="h-4 w-4" />} label="Entregas hoje" value={d.deliveries_today} hint={`${weekDeliveries} nos últimos 7 dias`} to="/admin/entregas" />
              <Kpi icon={<Radar className="h-4 w-4" />} label="Em andamento" value={d.active_now} hint={`${d.searching_now} procurando entregador`} to="/admin/entregas" />
              <Kpi icon={<Wallet className="h-4 w-4" />} label="Faturado hoje" value={brl(d.gmv_today)} hint={`Mês: ${brl(d.gmv_month)}`} />
              <Kpi icon={<TrendingUp className="h-4 w-4" />} label="Receita GO hoje" value={brl(d.revenue_today)} hint={`7 dias: ${brl(weekRevenue)} · mês: ${brl(d.revenue_month)}`} />
              <Kpi icon={<Bike className="h-4 w-4" />} label="Motoboys online" value={d.couriers_online} hint={`${d.couriers_total} aprovados`} to="/admin/motoboys" />
              <Kpi icon={<Clock className="h-4 w-4" />} label="Aguardando aprovação" value={d.couriers_pending} to="/admin/motoboys" />
              <Kpi icon={<Store className="h-4 w-4" />} label="Lojistas" value={d.merchants_total} to="/admin/lojistas" />
              <Kpi icon={<AlertTriangle className="h-4 w-4" />} label="Estornos pendentes" value={d.refunds_pending} to="/admin/financeiro" />
            </div>

            {/* gráficos */}
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <section className="rounded-[1.75rem] bg-white p-5 shadow-soft ring-1 ring-black/5">
                <div className="flex items-baseline justify-between">
                  <h2 className="font-bold">Entregas concluídas</h2>
                  <span className="text-xs font-semibold text-brand-muted">14 dias</span>
                </div>
                <div className="mt-3 h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={series}>
                      <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip formatter={(v: number) => [v, 'Entregas']} labelFormatter={(l) => `Dia ${l}`} />
                      <Bar dataKey="deliveries" name="Entregas" fill="#FF5A00" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
              <section className="rounded-[1.75rem] bg-white p-5 shadow-soft ring-1 ring-black/5">
                <div className="flex items-baseline justify-between">
                  <h2 className="font-bold">Receita GO</h2>
                  <span className="text-xs font-semibold text-brand-muted">14 dias</span>
                </div>
                <div className="mt-3 h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={series}>
                      <defs>
                        <linearGradient id="goRevenue" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#FF5A00" stopOpacity={0.45} />
                          <stop offset="100%" stopColor="#FF5A00" stopOpacity={0.03} />
                        </linearGradient>
                      </defs>
                      <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip formatter={(v: number) => [brl(v), 'Receita']} labelFormatter={(l) => `Dia ${l}`} />
                      <Area type="monotone" dataKey="revenue" name="Receita" stroke="#FF5A00" strokeWidth={2.5} fill="url(#goRevenue)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </div>

            {can('couriers') && (
              <section className="mt-4 overflow-hidden rounded-[1.75rem] bg-white shadow-soft ring-1 ring-black/5">
                <div className="flex items-center justify-between p-5 pb-3">
                  <h2 className="font-bold">Motoboys no mapa</h2>
                  <span className="flex items-center gap-3">
                    <CourierLegend counts={{
                      available: mapData.available.length,
                      busy: mapData.busy.length,
                      offline: mapData.offline.length ? mapData.offlineCount : Math.max(0, d.couriers_total - online.length),
                    }} className="flex flex-wrap gap-4 space-y-0" />
                    <b className="text-brand-black">{online.length}</b>
                  </span>
                </div>
                <MapView center={center} zoom={12} markers={markers} zones={zones} fit={markers.length > 1} className="h-72" />
              </section>
            )}
          </div>

          {/* painel direito escuro: pendências + recentes */}
          <aside className="rounded-[2rem] bg-brand-black p-5 text-white xl:sticky xl:top-6">
            <h2 className="font-display text-lg font-extrabold">Precisa de atenção</h2>
            <div className="mt-4 space-y-2">
              <Link to="/admin/motoboys" className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                <span className="flex items-center gap-2 text-sm font-semibold"><Bike className="h-4 w-4 text-brand-orange" /> Cadastros aguardando revisão</span>
                <b className={d.couriers_pending ? 'text-brand-orange' : 'text-white/50'}>{d.couriers_pending}</b>
              </Link>
              <Link to="/admin/entregas" className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                <span className="flex items-center gap-2 text-sm font-semibold"><Radar className="h-4 w-4 text-brand-orange" /> Procurando entregador</span>
                <b className={d.searching_now ? 'text-brand-orange' : 'text-white/50'}>{d.searching_now}</b>
              </Link>
              <Link to="/admin/financeiro" className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                <span className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle className="h-4 w-4 text-brand-orange" /> Estornos pendentes</span>
                <b className={d.refunds_pending ? 'text-brand-orange' : 'text-white/50'}>{d.refunds_pending}</b>
              </Link>
              <div className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3">
                <span className="flex items-center gap-2 text-sm font-semibold"><Package className="h-4 w-4 text-brand-orange" /> Em andamento agora</span>
                <b>{d.active_now}</b>
              </div>
            </div>

            <h3 className="mt-6 font-display font-extrabold">Entregas recentes</h3>
            {filtered.length === 0 ? (
              <p className="mt-3 text-sm text-white/50">{q ? 'Nada encontrado para essa busca.' : 'Nenhuma entrega ainda.'}</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {recentPage.pageItems.map((r) => (
                  <li key={r.id}>
                    <Link to="/admin/entregas" className="block rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                      <span className="flex items-center justify-between gap-2">
                        <b className="text-sm">{r.code}</b>
                        <span className="rounded-full bg-brand-orange/15 px-2 py-0.5 text-[11px] font-bold text-brand-orange">
                          {STATUS_LABEL[r.status] ?? r.status}
                        </span>
                      </span>
                      <span className="mt-1 block truncate text-xs text-white/60">
                        {r.pickup_name} → {r.recipient_name}{r.courier_name ? ` · ${r.courier_name}` : ''}
                      </span>
                      <span className="mt-0.5 block text-xs font-semibold text-white/80">{brl(r.price_total_cents)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <Pagination dark page={recentPage.page} totalPages={recentPage.totalPages} total={recentPage.total} onPage={recentPage.setPage} />

            <Link to="/admin/entregas" className="mt-5 block rounded-full bg-brand-orange py-3.5 text-center font-display font-extrabold text-white">
              Ver todas as entregas
            </Link>
          </aside>
        </div>
      )}
    </div>
  );
}
