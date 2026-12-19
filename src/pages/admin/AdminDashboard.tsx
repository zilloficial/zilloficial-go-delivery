import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import {
  AlertTriangle, Bell, Bike, CheckCircle2, Package, Radar, Search, TrendingUp, Wallet,
} from 'lucide-react';
import { AnimatedMoney, AnimatedNumber, EyeToggle, useHiddenValues } from '@/components/animated-money';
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
  revenue_month: number; revenue_today_subscriptions?: number; revenue_today_recharge_fees?: number;
  couriers_online: number; couriers_pending: number; couriers_total: number;
  merchants_total: number; refunds_pending: number; series: { day: string; deliveries: number; revenue: number }[];
}
interface Recent { id: string; code: string; status: string; created_at: string; pickup_name: string; recipient_name: string; price_total_cents: number; courier_name: string | null }

function Kpi({ icon, label, value, hint, to }: { icon: React.ReactNode; label: string; value: React.ReactNode; hint?: React.ReactNode; to?: string }) {
  const body = (
    <div className="h-full rounded-3xl bg-white p-5 shadow-soft ring-1 ring-black/5 transition hover:shadow-lift">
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
  const { hidden, toggleHidden } = useHiddenValues('go-admin-finance-hidden');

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
  const filtered = recent.filter((r) => !q
    || `${r.code} ${r.pickup_name} ${r.recipient_name} ${r.courier_name ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const recentPage = usePagination(filtered, [q]);
  const firstName = profile?.full_name?.split(' ')[0] ?? 'Super Admin';
  const attention = d ? d.couriers_pending + d.refunds_pending + d.searching_now : 0;

  return (
    <div className="mx-auto max-w-[1400px]">
      {/* topo: busca + alertas (layout da referência) */}
      <div className="mb-5 flex items-center gap-3">
        <label className="flex h-12 max-w-md flex-1 items-center gap-2 rounded-2xl border border-black/10 bg-white px-4 shadow-soft transition focus-within:border-brand-orange focus-within:ring-4 focus-within:ring-brand-orange/15">
          <Search className="h-4 w-4 shrink-0 text-brand-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar entrega, loja, cliente ou motoboy…"
            className="w-full bg-transparent text-base text-brand-black outline-none placeholder:text-brand-muted" />
        </label>
        <Link to="/admin/avisos" aria-label="Avisos" className="relative grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white shadow-soft ring-1 ring-black/5">
          <Bell className="h-5 w-5" />
          {attention > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-brand-orange px-1 text-caption font-bold text-white">{attention}</span>}
        </Link>
        <span className="hidden shrink-0 rounded-full bg-brand-black px-4 py-2 text-xs font-bold text-white sm:block">
          {info?.is_superadmin ? 'Super Admin' : 'Equipe'} · atualiza a cada 30s
        </span>
      </div>

      {err && <p className="mb-4 text-sm text-red-600">{err}</p>}
      {!d ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-4"><Skeleton className="h-36 rounded-4xl" /><div className="grid grid-cols-2 gap-4 md:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-3xl" />)}</div></div>
          <Skeleton className="h-[520px] rounded-4xl" />
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0">
            {/* banner de boas-vindas */}
            <section className="relative overflow-hidden rounded-4xl bg-brand-black p-6 text-white md:p-8">
              <div className="absolute -right-16 -top-24 h-64 w-64 rounded-full bg-go-gradient opacity-30 blur-2xl" />
              <div className="relative">
                <h1 className="font-display text-2xl font-extrabold md:text-3xl">Olá, {firstName}! 👋</h1>
                <p className="mt-1 text-sm text-white/70">Resumo de hoje da operação GOLEVA.</p>
                <div className="mt-5 flex flex-wrap gap-2">
                  <Link to="/admin/entregas" className="btn-primary h-11 px-4 text-sm">Ver entregas</Link>
                  <Link to="/admin/motoboys" className="inline-flex h-11 items-center rounded-2xl bg-white/10 px-4 text-sm font-semibold text-white transition hover:bg-white/20">
                    {d.couriers_pending > 0 ? `${d.couriers_pending} cadastro${d.couriers_pending > 1 ? 's' : ''} aguardando revisão` : 'Motoboys'}
                  </Link>
                </div>
              </div>
            </section>

            {/* poucos números grandes: operação, receita GOLEVA explicada e motoboys */}
            <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Kpi icon={<Package className="h-4 w-4" />} label="Entregas hoje"
                value={<AnimatedNumber value={d.deliveries_today} />}
                hint={`${d.active_now} em andamento agora${d.searching_now ? ` · ${d.searching_now} procurando entregador` : ''} · ${weekDeliveries} em 7 dias`}
                to="/admin/entregas" />
              <div className="relative">
                <Kpi icon={<TrendingUp className="h-4 w-4" />} label="Receita GOLEVA hoje"
                  value={<AnimatedMoney cents={d.revenue_today} hidden={hidden} />}
                  hint={(
                    <span className="block space-y-0.5">
                      <span className="block">Mensalidades dos motoboys: <b className="text-brand-black"><AnimatedMoney cents={d.revenue_today_subscriptions ?? 0} hidden={hidden} /></b></span>
                      <span className="block">Taxas das recargas dos lojistas: <b className="text-brand-black"><AnimatedMoney cents={d.revenue_today_recharge_fees ?? 0} hidden={hidden} /></b></span>
                      <span className="block">Mês: <AnimatedMoney cents={d.revenue_month} hidden={hidden} /></span>
                    </span>
                  )} to="/admin/financeiro" />
                <span className="absolute bottom-2 right-2"><EyeToggle hidden={hidden} onToggle={toggleHidden} /></span>
              </div>
              <Kpi icon={<Wallet className="h-4 w-4" />} label="Corridas hoje — motoboys"
                value={<AnimatedMoney cents={d.gmv_today} hidden={hidden} />}
                hint={<span>100% do frete, vai para os motoboys · mês: <AnimatedMoney cents={d.gmv_month} hidden={hidden} /></span>} />
              <Kpi icon={<Bike className="h-4 w-4" />} label="Motoboys online"
                value={<AnimatedNumber value={d.couriers_online} />}
                hint={`${d.couriers_total} aprovados · ${d.merchants_total} lojistas`}
                to="/admin/motoboys" />
            </div>

            <section className="mt-4 rounded-3xl bg-white p-5 shadow-soft ring-1 ring-black/5">
              <div className="flex items-baseline justify-between">
                <h2 className="font-bold">Entregas concluídas</h2>
                <span className="text-xs font-semibold text-brand-muted">14 dias</span>
              </div>
              <div className="mt-3 h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={series}>
                    <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(v: number) => [v, 'Entregas']} labelFormatter={(l) => `Dia ${l}`} />
                    <Bar dataKey="deliveries" name="Entregas" fill="#FF5A00" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            {can('couriers') && (
              <section className="mt-4 overflow-hidden rounded-3xl bg-white shadow-soft ring-1 ring-black/5">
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
          <aside className="no-scrollbar rounded-4xl bg-brand-black p-5 text-white lg:sticky lg:top-[calc(var(--go-top-banner,0px)+1.5rem)] lg:max-h-[calc(100dvh-var(--go-top-banner,0px)-3rem)] lg:overflow-y-auto">
            <h2 className="font-display text-lg font-extrabold">Precisa de atenção</h2>
            {attention === 0 ? (
              <p className="mt-4 flex items-center gap-2 rounded-2xl bg-white/5 px-4 py-3 text-sm font-semibold text-white/80">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" /> Tudo em dia, nada pendente.
              </p>
            ) : (
              <div className="mt-4 space-y-2">
                {d.couriers_pending > 0 && (
                  <Link to="/admin/motoboys" className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                    <span className="flex items-center gap-2 text-sm font-semibold"><Bike className="h-4 w-4 text-brand-orange" /> Cadastros aguardando revisão</span>
                    <b className="text-brand-orange">{d.couriers_pending}</b>
                  </Link>
                )}
                {d.searching_now > 0 && (
                  <Link to="/admin/entregas" className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                    <span className="flex items-center gap-2 text-sm font-semibold"><Radar className="h-4 w-4 text-brand-orange" /> Procurando entregador</span>
                    <b className="text-brand-orange">{d.searching_now}</b>
                  </Link>
                )}
                {d.refunds_pending > 0 && (
                  <Link to="/admin/financeiro" className="flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 hover:bg-white/10">
                    <span className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle className="h-4 w-4 text-brand-orange" /> Estornos pendentes</span>
                    <b className="text-brand-orange">{d.refunds_pending}</b>
                  </Link>
                )}
              </div>
            )}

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
                        <span className="rounded-full bg-brand-orange/15 px-2 py-0.5 text-caption font-bold text-brand-orangeDeep">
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

            <Link to="/admin/entregas" className="btn-primary mt-5 w-full">
              Ver todas as entregas
            </Link>
          </aside>
        </div>
      )}
    </div>
  );
}
