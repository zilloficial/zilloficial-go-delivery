import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, ChevronRight, Clock, MapPin, Package, Power, Route, Signal, Store, Wallet } from 'lucide-react';
import { CenterButton, MapView, PanTo, type MapMarker } from '@/components/map/MapView';
import { Avatar, BottomNav, courierNav, FullScreenLoader, NotificationBell } from '@/components/layout';
import { Alert, Button } from '@/components/ui';
import { BannerCarousel } from '@/components/BannerCarousel';
import { useAuth } from '@/context/AuthProvider';
import { fetchTodayStats, useCourier, type TodayStats } from '@/hooks/useCourier';
import { useCourierTracking } from '@/hooks/useCourierTracking';
import { useOnline } from '@/hooks/useOnline';
import { apiGet, apiPost, subscribeEvents, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { alertNewOffer } from '@/lib/push';
import { useSignedUrl } from '@/lib/storage';
import { brl, CATEGORY_LABEL, km, minutes } from '@/lib/format';
import { getCurrentPosition, type LatLng } from '@/lib/geo';

interface Offer {
  offer_id: string; delivery_id: string; expires_at: string; payout_cents: number; merchant_name: string; pickup_address: string;
  pickup_lat: number; pickup_lng: number; distance_to_pickup_m: number; trip_distance_m: number; trip_duration_s: number;
  dropoff_district: string; dropoff_lat: number; dropoff_lng: number; package_category: string; route_polyline: string | null;
}

function fmtDuration(s: number) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h${String(m).padStart(2, '0')}` : `${m} min`; }

function OfferCard({ offer, onAccept, onReject, busy }: { offer: Offer; onAccept: () => void; onReject: () => void; busy: boolean }) {
  const total = 20;
  const [left, setLeft] = useState(() => Math.max(0, (new Date(offer.expires_at).getTime() - Date.now()) / 1000));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, (new Date(offer.expires_at).getTime() - Date.now()) / 1000)), 200);
    return () => clearInterval(t);
  }, [offer.expires_at]);
  return (
    <motion.div initial={{ y: 400 }} animate={{ y: 0 }} exit={{ y: 400 }} transition={{ type: 'spring', damping: 26 }}
      className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-xl rounded-t-[2rem] bg-white p-5 shadow-[0_-20px_60px_-20px_rgba(0,0,0,0.35)] safe-bottom">
      <div className="h-1.5 overflow-hidden rounded-full bg-black/5">
        <motion.div className="h-full bg-go-gradient" style={{ width: `${(left / total) * 100}%` }} />
      </div>
      <div className="mt-4 flex items-end justify-between">
        <div>
          <p className="font-display text-5xl font-extrabold tracking-tight">{brl(offer.payout_cents)}</p>
          <p className="font-medium text-brand-muted">Você recebe</p>
        </div>
        <div className="grid h-14 w-14 place-items-center rounded-full border-4 border-brand-orange font-display text-xl font-bold">{Math.ceil(left)}</div>
      </div>
      <div className="mt-4 space-y-2.5 text-sm">
        <p className="flex items-center gap-2"><Store className="h-4 w-4 text-brand-orange" /><b>{offer.merchant_name}</b></p>
        <p className="flex items-center gap-2"><MapPin className="h-4 w-4 text-brand-orange" />Coleta a {km(offer.distance_to_pickup_m)}</p>
        <p className="flex items-center gap-2"><Route className="h-4 w-4 text-brand-orange" />Percurso de {km(offer.trip_distance_m)} até {offer.dropoff_district}</p>
        <p className="flex items-center gap-2"><Clock className="h-4 w-4 text-brand-orange" />Tempo estimado de {minutes(offer.trip_duration_s)}</p>
        <p className="flex items-center gap-2"><Package className="h-4 w-4 text-brand-orange" />{CATEGORY_LABEL[offer.package_category]}</p>
      </div>
      <div className="mt-5 grid grid-cols-[1fr_2fr] gap-3">
        <Button variant="outline" size="lg" onClick={onReject} disabled={busy}>Recusar</Button>
        <Button size="lg" onClick={onAccept} loading={busy}>Aceitar entrega</Button>
      </div>
    </motion.div>
  );
}

export default function CourierHome() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const { courier, activeId, loading, reload } = useCourier();
  const net = useOnline();
  const online = !!courier?.is_online;
  const tracking = useCourierTracking(online || !!activeId, !!activeId);
  const [stats, setStats] = useState<TodayStats | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [realtimeOk, setRealtimeOk] = useState(true);
  const [recenter, setRecenter] = useState(0);
  const [fallbackPos, setFallbackPos] = useState<LatLng | null>(null);
  const seen = useRef(new Set<string>());
  const avatarUrl = useSignedUrl('avatars', profile?.avatar_path);

  const loadOffers = useCallback(async () => {
    const data = await apiGet<unknown>('/courier/offers').catch(() => []);
    const list = unwrapList<Offer>(data, 'offers');
    if (list.some((o) => !seen.current.has(o.offer_id))) alertNewOffer();
    list.forEach((o) => seen.current.add(o.offer_id));
    setOffers(list);
  }, []);

  useEffect(() => { fetchTodayStats().then(setStats); const t = setInterval(() => fetchTodayStats().then(setStats), 60000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!tracking.position) getCurrentPosition().then((p) => setFallbackPos({ lat: p.coords.latitude, lng: p.coords.longitude })).catch(() => undefined); }, [tracking.position]);

  useEffect(() => {
    if (!profile || !online) { setOffers([]); return; }
    loadOffers();
    const off = subscribeEvents(
      (event) => { if (event.type === 'offer.created' || event.type === 'offer.updated') loadOffers(); },
      setRealtimeOk,
    );
    // segurança extra caso o SSE caia: relê a cada 15 s (fallback polling)
    const t = setInterval(loadOffers, 15000);
    return () => { off(); clearInterval(t); };
  }, [profile, online, loadOffers]);

  // remove ofertas vencidas da tela
  useEffect(() => {
    if (!offers.length) return;
    const t = setInterval(() => setOffers((o) => o.filter((x) => new Date(x.expires_at).getTime() > Date.now())), 1000);
    return () => clearInterval(t);
  }, [offers.length]);

  if (loading || !courier) return <FullScreenLoader />;
  if (courier.approval_status !== 'approved') return <Navigate to="/entregador/cadastro" replace />;

  const toggle = async () => {
    setBusy(true); setMsg(null);
    try {
      if (online) await apiPost('/courier/me/online', { online: false });
      else {
        const p = await getCurrentPosition();
        await apiPost('/courier/me/online', { online: true, lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
      }
      await reload();
    } catch (e) { setMsg(errorMessage(e)); }
    setBusy(false);
  };
  const offer = offers[0];
  const accept = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ delivery_id: string }>(`/courier/offers/${offer.offer_id}/accept`);
      nav(`/entregador/entrega/${r.delivery_id}`);
    } catch (e) { setMsg(errorMessage(e)); loadOffers(); }
    setBusy(false);
  };
  const reject = async () => { await apiPost(`/courier/offers/${offer.offer_id}/reject`).catch(() => undefined); loadOffers(); };

  const me = tracking.position ?? fallbackPos;
  const markers: MapMarker[] = [];
  if (me) markers.push({ id: 'me', kind: 'me', position: me });
  if (offer) {
    markers.push({ id: 'pickup', kind: 'store', position: { lat: offer.pickup_lat, lng: offer.pickup_lng } });
    markers.push({ id: 'drop', kind: 'dest', position: { lat: offer.dropoff_lat, lng: offer.dropoff_lng } });
  }
  const connected = net && realtimeOk;

  return (
    <div className="relative h-dvh overflow-hidden bg-white">
        <MapView center={me ?? { lat: -15.78, lng: -47.93 }} zoom={me ? 15 : 4} markers={markers} polyline={offer?.route_polyline}
          fit={!!offer} padding={80} className="absolute inset-x-0 top-0 h-[75dvh]">
          <PanTo target={me} nonce={recenter} />
        </MapView>

      {/* cabeçalho flutuante */}
      <div className="absolute inset-x-0 top-0 z-10 mx-auto flex max-w-xl items-center gap-3 p-4 safe-top">
        <div className="glass flex flex-1 items-center gap-3 rounded-2xl p-2 pr-4 shadow-soft">
          <Avatar url={avatarUrl} name={profile?.full_name} size={42} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">{profile?.full_name.split(' ')[0]}</p>
            <p className="text-xs text-brand-muted">Hoje <b className="text-brand-black">{brl(stats?.earnings_cents)}</b></p>
          </div>
          <span className={`flex items-center gap-1 text-[11px] font-semibold ${connected ? 'text-emerald-600' : 'text-red-600'}`}>
            <Signal className="h-3.5 w-3.5" />{connected ? 'Conectado' : 'Sem conexão'}
          </span>
        </div>
        <NotificationBell to="/entregador/notificacoes" />
      </div>

      <div className="absolute right-4 top-[calc(75dvh-5.5rem)] z-10"><CenterButton onClick={() => setRecenter((n) => n + 1)} /></div>

      {/* painel inferior */}
      <div className="absolute inset-x-0 bottom-0 z-10 mx-auto max-w-xl rounded-t-[2rem] bg-white px-5 pb-24 pt-4 shadow-[0_-12px_40px_-20px_rgba(0,0,0,0.3)]">
        {activeId ? (
          <Link to={`/entregador/entrega/${activeId}`} className="flex items-center gap-3 rounded-2xl bg-brand-black p-4 text-white">
            <Package className="h-6 w-6 text-brand-yellow" /><span className="flex-1 font-semibold">Entrega em andamento</span><ChevronRight className="h-5 w-5" />
          </Link>
        ) : (
          <Button size="lg" block variant={online ? 'dark' : 'primary'} loading={busy} onClick={toggle} className="h-14">
            <Power className="h-5 w-5" />{online ? 'Você está online · Ficar offline' : 'Ficar online'}
          </Button>
        )}
        {(msg || tracking.error || (online && tracking.stale)) && (
          <div className="mt-2"><Alert tone={msg ? 'red' : 'orange'} icon={<AlertTriangle className="h-4 w-4" />}>
            {msg ?? tracking.error ?? 'Localização desatualizada. Mantenha o app aberto e o GPS ligado.'}
          </Alert></div>
        )}
        <div className="mt-3 grid grid-cols-4 gap-2 text-center">
          <Mini icon={<Wallet className="h-4 w-4" />} label="Ganhos" value={brl(stats?.earnings_cents)} />
          <Mini icon={<Package className="h-4 w-4" />} label="Entregas" value={String(stats?.deliveries ?? 0)} />
          <Mini icon={<Clock className="h-4 w-4" />} label="Online" value={fmtDuration(stats?.online_seconds ?? 0)} />
          <Mini icon={<Route className="h-4 w-4" />} label="Rodados" value={km(stats?.distance_m ?? 0)} />
        </div>
        {online && !offer && !activeId && <p className="mt-3 text-center text-xs text-brand-muted">Aguardando novas entregas perto de você…</p>}
        {!online && !activeId && <BannerCarousel className="mt-3" />}
      </div>

      <AnimatePresence>{offer && !activeId && <OfferCard key={offer.offer_id} offer={offer} onAccept={accept} onReject={reject} busy={busy} />}</AnimatePresence>
      {!offer && <BottomNav items={courierNav} />}
    </div>
  );
}

function Mini({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-brand-bg px-1 py-2.5">
      <div className="mx-auto w-fit text-brand-orange">{icon}</div>
      <p className="mt-1 font-display text-sm font-bold leading-none">{value}</p>
      <p className="mt-1 text-[10px] text-brand-muted">{label}</p>
    </div>
  );
}
