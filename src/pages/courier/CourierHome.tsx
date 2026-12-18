import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Backpack, BadgeCheck, Bike, ChevronDown, ChevronRight, ChevronUp, Clock, Flame, KeyRound, MapPin, Package, Power, Radar, Route, Signal, Trophy, Wallet } from 'lucide-react';
import { CenterButton, MapView, PanTo, type MapMarker } from '@/components/map/MapView';
import { Avatar, BottomNav, courierAction, courierNav, FullScreenLoader, NotificationBell } from '@/components/layout';
import { Alert, Button } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { fetchTodayStats, useCourier, type TodayStats } from '@/hooks/useCourier';
import { useCourierTracking } from '@/hooks/useCourierTracking';
import { useOnline } from '@/hooks/useOnline';
import { useZones } from '@/hooks/useZones';
import { ApiError, apiGet, apiPost, subscribeEvents, unwrapList } from '@/lib/api';
import { courierConnected } from '@/lib/connection';
import { errorMessage } from '@/lib/errors';
import {
  installCallSoundUnlock, preloadCallSound, shouldRing, startCallSound, stopCallSound, unlockCallSound,
} from '@/lib/callSound';
import { useSignedUrl } from '@/lib/storage';
import { brl, CATEGORY_LABEL, km, minutes } from '@/lib/format';
import { CheckRow, RouteTimeline, SoonRow, fmtDuration } from './ui';
import { SubscriptionCard } from './SubscriptionCard';
import { geoPermission, getCurrentPosition, isGeoDenied, resolveLocateTarget, type LatLng } from '@/lib/geo';
import { courierGpsGate } from '@/lib/activations';
import { CourierGpsRequiredCard } from '@/components/ActivationCards';
import { OFFERS_POLL_MS, OFFERS_POLL_REALTIME_MS, type PendingDelivery } from '@/lib/pending';
import {
  callPhase, callScreenSecondsLeft, eligiblePending, pendingBadgeLabel,
} from '@/lib/callAlert';
import { AnimatedMoney, EyeToggle, HIDDEN_MONEY, useHiddenValues } from '@/components/animated-money';
import { ownCourierStatus } from '@/lib/courierMap';
import {
  clampPanelHeight, nextPanelSnapOnTap, snapPanel,
  type PanelSnap, type PanelSnapHeights,
} from '@/lib/panelDrag';

interface OfferStop { seq: number; address: string; number: string | null; district: string | null; city: string | null; state: string | null }
interface Offer {
  offer_id: string; delivery_id: string; expires_at: string; payout_cents: number; merchant_name: string; pickup_address: string;
  pickup_lat: number; pickup_lng: number; distance_to_pickup_m: number; trip_distance_m: number; trip_duration_s: number;
  dropoff_district: string; dropoff_lat: number; dropoff_lng: number; package_category: string; route_polyline: string | null;
  dropoff_address?: string; dropoff_number?: string; dropoff_city?: string | null; dropoff_state?: string | null;
  stops_count?: number; stops?: OfferStop[];
}

function stopLine(s: { address: string; number?: string | null; district?: string | null; city?: string | null; state?: string | null }) {
  const cityState = [s.city, s.state].filter(Boolean).join('/');
  return [`${s.address}${s.number ? `, ${s.number}` : ''}`, s.district, cityState].filter(Boolean).join(' · ');
}


/** Dados do cartão de chamada: nascem da corrida pendente (mesmo instante
 * do toque) e a oferta com timer, quando o raio alcança o motoboy, só
 * confirma o mesmo cartão. */
interface CallData {
  delivery_id: string; payout_cents: number; merchant_name: string; pickup_address: string;
  pickup_lat: number; pickup_lng: number; distance_to_pickup_m: number; trip_distance_m: number;
  trip_duration_s: number; dropoff_district: string; dropoff_lat: number; dropoff_lng: number;
  package_category: string; route_polyline: string | null;
  dropoff_address?: string | null; dropoff_number?: string | null;
  dropoff_city?: string | null; dropoff_state?: string | null;
  stops?: OfferStop[];
}

function OfferCard({ offer, secondsLeft, pendingCount, onAccept, onReject, busy }: {
  offer: CallData; secondsLeft: number; pendingCount: number;
  onAccept: () => void; onReject: () => void; busy: boolean;
}) {
  const total = 20;
  const left = secondsLeft;
  const stops = offer.stops ?? [];
  const hasStops = stops.length > 1;
  const finalStop = hasStops ? stops[stops.length - 1] : null;
  const destination = finalStop
    ? stopLine(finalStop)
    : offer.dropoff_address
      ? stopLine({ address: offer.dropoff_address, number: offer.dropoff_number ?? undefined, district: offer.dropoff_district, city: offer.dropoff_city, state: offer.dropoff_state })
      : offer.dropoff_district;
  return (
    <motion.div initial={{ y: 400 }} animate={{ y: 0 }} exit={{ y: 400 }} transition={{ type: 'spring', damping: 26 }}
      className="fixed inset-x-0 bottom-0 z-40 mx-auto max-h-[calc(100dvh-env(safe-area-inset-top,0px)-0.75rem)] max-w-xl overflow-y-auto rounded-t-4xl bg-white px-5 pt-5 md:max-w-2xl md:px-7 md:pt-7 shadow-[0_-20px_60px_-20px_rgba(0,0,0,0.35)] safe-bottom [--safe-bottom-pad:1.25rem]">
      <div className="-mx-5 -mt-5 flex items-center justify-between gap-2 rounded-t-4xl bg-brand-black px-5 py-3 text-white">
        <p className="flex items-center gap-2 font-display text-base font-extrabold uppercase tracking-wide">
          Nova entrega
          {pendingCount > 0 && (
            <span className="flex items-center gap-1.5 rounded-full bg-brand-orange px-2.5 py-0.5 text-caption font-bold normal-case tracking-normal"
              aria-label={pendingBadgeLabel(pendingCount)}>
              <span aria-hidden className="h-2 w-2 rounded-full bg-white" />
              {pendingCount} {pendingCount === 1 ? 'pendente' : 'pendentes'}
            </span>
          )}
        </p>
        <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 font-display text-sm font-bold" aria-label={`Expira em ${Math.ceil(left)} segundos`}>
          <Clock className="h-4 w-4 text-brand-yellow" />{Math.ceil(left)}s
        </span>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/5">
        <motion.div className="h-full bg-go-gradient" style={{ width: `${(left / total) * 100}%` }} />
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <p className="font-display text-5xl font-extrabold tracking-tight">{brl(offer.payout_cents)}</p>
          <p className="font-medium text-brand-muted">Você recebe</p>
        </div>
        <div className="text-right">
          <p className="font-display text-3xl font-extrabold tracking-tight">{km(offer.distance_to_pickup_m + offer.trip_distance_m)}</p>
          <p className="font-medium text-brand-muted">Distância total</p>
        </div>
      </div>
      <div className="mt-5">
        <RouteTimeline
          pickupTitle={offer.merchant_name}
          pickupDetail={`${offer.pickup_address} · a ${km(offer.distance_to_pickup_m)} de você`}
          dropTitle={hasStops ? `Destino final · parada ${String(stops.length).padStart(2, '0')}` : 'Destino'}
          dropDetail={`${destination} · percurso de ${km(offer.trip_distance_m)} · ${minutes(offer.trip_duration_s)}`}
        />
      </div>
      <div className="mt-4 rounded-2xl bg-brand-bg p-4">
        <p className="flex items-center gap-1.5 text-caption font-bold uppercase tracking-wide text-brand-muted">
          <MapPin className="h-3.5 w-3.5 text-brand-orange" />
          {hasStops ? `Rota com ${stops.length} paradas` : 'Sem paradas'}
        </p>
        {hasStops ? (
          <ol className="mt-2 space-y-1.5">
            {stops.map((s) => (
              <li key={s.seq} className="flex items-baseline gap-2 text-sm">
                <span className="shrink-0 rounded-md bg-brand-black px-1.5 py-0.5 font-display text-caption font-extrabold text-white">{String(s.seq).padStart(2, '0')}</span>
                <span className="font-medium">{stopLine(s)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-1 text-sm font-medium">Entrega direta em {destination}.</p>
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2 text-xs font-semibold">
        <span className="flex items-center gap-1.5 rounded-full bg-brand-bg px-3 py-1.5"><Route className="h-3.5 w-3.5 text-brand-orange" />Total {km(offer.distance_to_pickup_m + offer.trip_distance_m)}</span>
        <span className="flex items-center gap-1.5 rounded-full bg-brand-bg px-3 py-1.5"><Clock className="h-3.5 w-3.5 text-brand-orange" />{minutes(offer.trip_duration_s)}</span>
        <span className="flex items-center gap-1.5 rounded-full bg-brand-bg px-3 py-1.5"><Package className="h-3.5 w-3.5 text-brand-orange" />{CATEGORY_LABEL[offer.package_category] ?? offer.package_category}</span>
      </div>
      <div className="mt-5 grid grid-cols-[1fr_2fr] gap-3">
        <Button variant="outline" size="lg" className="border-transparent bg-black/5 hover:bg-black/10" onClick={onReject} disabled={busy}>Recusar</Button>
        <Button size="lg" onClick={onAccept} loading={busy}>Aceitar</Button>
      </div>
    </motion.div>
  );
}

export default function CourierHome() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const { courier, vehicle, activeId, activeDeliveries, maxActiveDeliveries, canTakeMore, loading, reload } = useCourier();
  const net = useOnline();
  const zones = useZones();
  const online = !!courier?.is_online;
  const tracking = useCourierTracking(online || !!activeId, !!activeId);
  const [stats, setStats] = useState<TodayStats | null>(null);
  // Mesma chave da tela Ganhos: escondeu num lugar, esconde no outro.
  const { hidden: hiddenValues, toggleHidden: toggleHiddenValues } = useHiddenValues('go-earnings-hidden');
  const [challenges, setChallenges] = useState<{ id: string; title: string; target_deliveries: number; reward_kind: string; bonus_cents: number | null; benefit_text: string | null; ends_at: string; progress: number; completed_at: string | null }[]>([]);
  useEffect(() => {
    const load = () => apiGet<{ challenges: typeof challenges }>('/courier/me/challenges')
      .then((r) => setChallenges(r.challenges ?? [])).catch(() => undefined);
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [pendingList, setPendingList] = useState<PendingDelivery[]>([]);
  // Recusas explícitas dele: a corrida recusada nunca reabre a chamada
  // nem conta no badge, mesmo se o servidor ainda a listar por um ciclo.
  const [rejectedIds, setRejectedIds] = useState<ReadonlySet<string>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('go-rejected-deliveries') ?? '[]') as [string, number][];
      return new Set(raw.filter(([, at]) => Date.now() - at < 2 * 60 * 60_000).map(([id]) => id));
    } catch { return new Set(); }
  });
  // Ciclo da chamada: quando a corrida da frente apareceu pela 1ª vez.
  const [callCycle, setCallCycle] = useState<{ deliveryId: string; startedAt: number } | null>(null);
  const [callNow, setCallNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [realtimeOk, setRealtimeOk] = useState(true);
  // API alcançável pela leitura normal (polling de ofertas). O indicador
  // usa os dois canais: SSE fora com a API respondendo é conectado.
  const [apiOk, setApiOk] = useState(true);
  const [recenter, setRecenter] = useState(0);
  // Mapa segue o motoboy em tempo real; arrastar pausa, botão de
  // localização retoma. Com oferta na tela, o enquadramento da rota manda.
  const [following, setFollowing] = useState(true);
  const [locating, setLocating] = useState(false);
  // GPS obrigatório para ficar online: estado da permissão sem pedir nada
  // sozinho — o pedido só acontece no toque dele (ficar online/ativar GPS).
  const [gpsPerm, setGpsPerm] = useState<PermissionState | 'unsupported' | 'unknown'>('unknown');
  const [gpsTried, setGpsTried] = useState(false);
  useEffect(() => { void geoPermission().then(setGpsPerm); }, []);
  const centeredOnce = useRef(false);
  const [fallbackPos, setFallbackPos] = useState<LatLng | null>(null);
  // Painel inferior arrastável para ver o mapa inteiro: arrastou para
  // cima sobe, para baixo desce, soltando encaixa (minimizado,
  // intermediário ou expandido). Clique na alça continua alternando.
  // Minimizado não esconde oferta: o cartão Aceitar/Recusar abre por cima.
  const [panelSnap, setPanelSnap] = useState<PanelSnap>(() => {
    const saved = localStorage.getItem('go-courier-panel-snap');
    if (saved === 'min' || saved === 'mid' || saved === 'full') return saved;
    return localStorage.getItem('go-courier-panel-open') === '0' ? 'min' : 'full';
  });
  const panelRef = useRef<HTMLDivElement>(null);
  // Altura em px enquanto arrasta (null = parado no encaixe, altura CSS).
  const [panelDragH, setPanelDragH] = useState<number | null>(null);
  const panelDrag = useRef<{
    pointerId: number; startY: number; startH: number;
    lastY: number; lastT: number; velocity: number; moved: boolean;
  } | null>(null);
  const panelClickSuppressed = useRef(false);
  // Altura real do minimizado (alça + status + respiro da barra inferior
  // + safe-area), medida quando ele está nesse encaixe.
  const panelMinH = useRef(190);
  useEffect(() => {
    if (panelSnap === 'min' && panelDragH === null && panelRef.current) {
      panelMinH.current = panelRef.current.offsetHeight;
    }
  }, [panelSnap, panelDragH]);
  const panelHeights = (): PanelSnapHeights => {
    const vh = window.innerHeight;
    return {
      min: panelMinH.current,
      mid: Math.round(vh * 0.44),
      full: Math.round(vh * 0.68),
    };
  };
  const applyPanelSnap = (snap: PanelSnap) => {
    setPanelSnap(snap);
    localStorage.setItem('go-courier-panel-snap', snap);
    localStorage.setItem('go-courier-panel-open', snap === 'min' ? '0' : '1');
  };
  const onPanelPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const h = panelRef.current?.offsetHeight ?? panelHeights()[panelSnap];
    panelDrag.current = {
      pointerId: e.pointerId, startY: e.clientY, startH: h,
      lastY: e.clientY, lastT: performance.now(), velocity: 0, moved: false,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPanelPointerMove = (e: React.PointerEvent) => {
    const d = panelDrag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dy) < 6) return;
    d.moved = true;
    const now = performance.now();
    if (now > d.lastT) d.velocity = (e.clientY - d.lastY) / (now - d.lastT);
    d.lastY = e.clientY; d.lastT = now;
    setPanelDragH(clampPanelHeight(d.startH - dy, panelHeights()));
  };
  const onPanelPointerUp = (e: React.PointerEvent) => {
    const d = panelDrag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    panelDrag.current = null;
    if (!d.moved) return; // foi clique: o onClick alterna
    panelClickSuppressed.current = true;
    const heights = panelHeights();
    const h = clampPanelHeight(d.startH - (e.clientY - d.startY), heights);
    // Parado há um tempo antes de soltar não é flick.
    const velocity = performance.now() - d.lastT > 80 ? 0 : d.velocity;
    animatePanelTo(snapPanel(h, velocity, heights), h);
  };
  // Encaixe animado: fixa a altura em px, transiciona até o ponto e
  // depois volta para a altura CSS do encaixe.
  const [panelAnimating, setPanelAnimating] = useState(false);
  const panelAnimTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animatePanelTo = (snap: PanelSnap, fromH: number) => {
    const heights = panelHeights();
    const contentH = panelRef.current?.scrollHeight ?? heights.full;
    const target = snap === 'full' ? Math.min(heights.full, contentH) : heights[snap];
    applyPanelSnap(snap);
    if (panelAnimTimer.current) clearTimeout(panelAnimTimer.current);
    setPanelDragH(fromH);
    requestAnimationFrame(() => {
      setPanelAnimating(true);
      setPanelDragH(target);
      panelAnimTimer.current = setTimeout(() => {
        setPanelAnimating(false);
        setPanelDragH(null);
      }, 320);
    });
  };
  const togglePanel = () => {
    if (panelClickSuppressed.current) { panelClickSuppressed.current = false; return; }
    animatePanelTo(nextPanelSnapOnTap(panelSnap), panelRef.current?.offsetHeight ?? panelHeights()[panelSnap]);
  };
  const panelOpen = panelSnap !== 'min' || panelDragH !== null;
  const avatarUrl = useSignedUrl('avatars', profile?.avatar_path);

  const loadOffers = useCallback(async () => {
    // Ofertas e pendentes em paralelo, aplicadas juntas: o cartão de
    // chamada nasce da corrida pendente no mesmo render em que o toque
    // começa — nada de tocar primeiro e a tela aparecer segundos depois.
    const [offersRes, pendingRes] = await Promise.allSettled([
      apiGet<unknown>('/courier/offers'),
      apiGet<unknown>('/courier/pending-deliveries'),
    ]);
    if (offersRes.status === 'fulfilled') {
      setApiOk(true);
      setOffers(unwrapList<Offer>(offersRes.value, 'offers'));
    } else if (offersRes.reason instanceof ApiError && offersRes.reason.status === 0) {
      // Só falha de rede derruba o indicador; erro da API (4xx/5xx)
      // significa que o servidor respondeu — está conectado.
      setApiOk(false);
    }
    if (pendingRes.status === 'fulfilled') {
      setPendingList(unwrapList<PendingDelivery>(pendingRes.value, 'pending'));
    }
  }, []);

  useEffect(() => { fetchTodayStats().then(setStats); const t = setInterval(() => fetchTodayStats().then(setStats), 60000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!tracking.position) getCurrentPosition().then((p) => setFallbackPos({ lat: p.coords.latitude, lng: p.coords.longitude })).catch(() => undefined); }, [tracking.position]);

  // O mapa nasce sem posição (Brasil inteiro); quando a primeira posição
  // chega, centraliza nela com zoom de bairro. Depois disso quem manda é
  // o motoboy (arrastar o mapa ou tocar no botão de localização).
  const knownPos = tracking.position ?? fallbackPos;
  useEffect(() => {
    if (knownPos && !centeredOnce.current) {
      centeredOnce.current = true;
      setRecenter((n) => n + 1);
    }
  }, [knownPos]);

  useEffect(() => {
    if (!profile || !online) { setOffers([]); setPendingList([]); return; }
    loadOffers();
    const off = subscribeEvents(
      (event) => { if (event.type === 'offer.created' || event.type === 'offer.updated') loadOffers(); },
      (ok) => {
        setRealtimeOk(ok);
        // Reconectou: relê na hora o que pode ter chegado com o SSE fora.
        if (ok) loadOffers();
      },
    );
    return off;
  }, [profile, online, loadOffers]);

  // Polling de segurança rápido: a corrida tem que aparecer em 5–10 s.
  // Com o tempo real de pé o SSE avisa na hora e 4 s são rede de proteção;
  // sem ele, relê a cada 3 s. (Antes: 15 s / 5 s, somados ao raio lento
  // do despacho, davam os 30–40 s relatados.)
  useEffect(() => {
    if (!profile || !online) return;
    const t = setInterval(() => { if (!document.hidden) loadOffers(); },
      realtimeOk ? OFFERS_POLL_REALTIME_MS : OFFERS_POLL_MS);
    return () => clearInterval(t);
  }, [profile, online, realtimeOk, loadOffers]);

  // Voltou ao app: relê ofertas na hora (o polling pode ter dormido no
  // background) sem esperar o próximo ciclo nem refresh manual.
  useEffect(() => {
    if (!profile || !online) return;
    const onResume = () => loadOffers();
    window.addEventListener('go:resume', onResume);
    return () => window.removeEventListener('go:resume', onResume);
  }, [profile, online, loadOffers]);

  // remove ofertas vencidas da tela
  useEffect(() => {
    if (!offers.length) return;
    const t = setInterval(() => setOffers((o) => o.filter((x) => new Date(x.expires_at).getTime() > Date.now())), 1000);
    return () => clearInterval(t);
  }, [offers.length]);

  // Chamada da frente: primeira pendente elegível (recusadas fora). O
  // cartão nasce dela no mesmo instante do toque; a oferta com timer,
  // quando o raio do despacho alcança o motoboy, só confirma o cartão.
  const eligible = eligiblePending(pendingList, rejectedIds);
  const pendingCount = eligible.length;
  const headPending = eligible[0] ?? null;
  const headOffer = (headPending
    ? offers.find((o) => o.delivery_id === headPending.delivery_id)
    : offers.find((o) => !rejectedIds.has(o.delivery_id))) ?? null;
  const callDeliveryId = headPending?.delivery_id ?? headOffer?.delivery_id ?? null;
  const callData: CallData | null = headPending
    ? {
      delivery_id: headPending.delivery_id, payout_cents: headPending.payout_cents,
      merchant_name: headPending.merchant_name, pickup_address: headPending.pickup_address,
      pickup_lat: headPending.pickup_lat ?? headOffer?.pickup_lat ?? 0,
      pickup_lng: headPending.pickup_lng ?? headOffer?.pickup_lng ?? 0,
      distance_to_pickup_m: headPending.distance_to_pickup_m,
      trip_distance_m: headPending.trip_distance_m, trip_duration_s: headPending.trip_duration_s,
      dropoff_district: headPending.dropoff_district,
      dropoff_lat: headPending.dropoff_lat ?? headOffer?.dropoff_lat ?? 0,
      dropoff_lng: headPending.dropoff_lng ?? headOffer?.dropoff_lng ?? 0,
      package_category: headPending.package_category,
      route_polyline: headOffer?.route_polyline ?? null,
      dropoff_address: headPending.dropoff_address, dropoff_number: headPending.dropoff_number,
      dropoff_city: headPending.dropoff_city, dropoff_state: headPending.dropoff_state,
      stops: headPending.stops,
    }
    : headOffer;

  // Ciclo: tela normal (20 s) tocando → só o badge (10 s) → volta à tela
  // com toque, enquanto ninguém aceitar. Corrida nova na frente (ou a da
  // frente sair) reinicia o ciclo mostrando na hora.
  useEffect(() => {
    if (!callDeliveryId) { setCallCycle(null); return; }
    setCallCycle((c) => (c?.deliveryId === callDeliveryId ? c : { deliveryId: callDeliveryId, startedAt: Date.now() }));
    setCallNow(Date.now());
  }, [callDeliveryId]);
  useEffect(() => {
    if (!callDeliveryId) return;
    const t = setInterval(() => setCallNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [callDeliveryId]);
  const callStartedAt = callCycle?.deliveryId === callDeliveryId ? callCycle.startedAt : callNow;
  const callShowing = !!callData && canTakeMore && callPhase(callStartedAt, callNow) === 'showing';

  // Toque exclusivo de chamada: toca junto com a tela de chamada (mesmo
  // instante), para na fase só-badge e volta no re-alerta de 10 s; para
  // ao aceitar/recusar, ficar offline ou atingir o limite de entregas.
  // Desbloqueio invisível: qualquer toque do motoboy prepara o som e o
  // arquivo já fica pré-carregado. Sem banner e sem botão de testar.
  useEffect(() => { installCallSoundUnlock(); preloadCallSound(); }, []);
  useEffect(() => {
    const ring = shouldRing({
      online, atActiveLimit: !canTakeMore,
      offerCount: callShowing ? 1 : 0, pendingCount: 0, blocked: false,
    });
    if (ring) startCallSound(); else stopCallSound();
  }, [online, canTakeMore, callShowing]);
  useEffect(() => () => stopCallSound(), []);

  if (loading || !courier) return <FullScreenLoader />;
  if (!activeId && courier.approval_status !== 'approved' && !courier.is_test_account) return <Navigate to="/entregador/cadastro" replace />;

  const toggle = async () => {
    // Gesto do usuário: desbloqueia o toque de chamada para poder tocar alto.
    void unlockCallSound();
    setBusy(true); setMsg(null);
    try {
      if (online) await apiPost('/courier/me/online', { online: false });
      else {
        const p = await getCurrentPosition();
        await apiPost('/courier/me/online', { online: true, lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
      }
      await reload();
    } catch (e) {
      if (!online && (isGeoDenied(e) || /localiza|GPS/i.test(errorMessage(e)))) { setGpsTried(true); if (isGeoDenied(e)) setGpsPerm('denied'); }
      setMsg(errorMessage(e));
    }
    setBusy(false);
  };
  const offer = callData;
  const accept = async () => {
    if (!callDeliveryId) return;
    stopCallSound();
    setBusy(true); setMsg(null);
    try {
      // Com oferta, aceite pela oferta; sem ela ainda (raio não alcançou),
      // aceite direto pela pendente — os dois atômicos no servidor.
      const r = headOffer
        ? await apiPost<{ delivery_id: string }>(`/courier/offers/${headOffer.offer_id}/accept`)
        : await apiPost<{ delivery_id: string }>(`/courier/pending-deliveries/${callDeliveryId}/accept`);
      nav(`/entregador/entrega/${r.delivery_id}`);
    } catch (e) { setMsg(errorMessage(e)); loadOffers(); }
    setBusy(false);
  };
  const reject = async () => {
    if (!callDeliveryId) return;
    stopCallSound();
    // Recusa explícita: sai da frente na hora e nunca reabre a chamada.
    setRejectedIds((prev) => {
      const next = new Set(prev); next.add(callDeliveryId);
      try {
        const raw = JSON.parse(localStorage.getItem('go-rejected-deliveries') ?? '[]') as [string, number][];
        localStorage.setItem('go-rejected-deliveries',
          JSON.stringify([...raw.filter(([id]) => id !== callDeliveryId), [callDeliveryId, Date.now()]]));
      } catch { /* sem storage: vale nesta sessão */ }
      return next;
    });
    if (headOffer) await apiPost(`/courier/offers/${headOffer.offer_id}/reject`).catch(() => undefined);
    else await apiPost(`/courier/pending-deliveries/${callDeliveryId}/reject`).catch(() => undefined);
    loadOffers();
  };

  const me = tracking.position ?? fallbackPos;
  const markers: MapMarker[] = [];
  if (me) markers.push({ id: 'me', kind: `me-${ownCourierStatus(online, !!activeId)}`, position: me, heading: tracking.heading });
  if (offer) {
    markers.push({ id: 'pickup', kind: 'store', position: { lat: offer.pickup_lat, lng: offer.pickup_lng } });
    markers.push({ id: 'drop', kind: 'dest', position: { lat: offer.dropoff_lat, lng: offer.dropoff_lng } });
  }
  const connected = courierConnected({ net, realtimeOk, apiOk });

  // Botão de localização: centraliza na posição conhecida ou pede o GPS
  // na hora; negado/indisponível mostra o aviso em vez de silêncio.
  const locate = async () => {
    if (locating) return;
    setLocating(true);
    try {
      const target = await resolveLocateTarget(me);
      if (!me) setFallbackPos(target);
      centeredOnce.current = true;
      setFollowing(true);
      setMsg(null);
      setRecenter((n) => n + 1);
    } catch (e) {
      setMsg(errorMessage(e));
    }
    setLocating(false);
  };

  // Tela travada na viewport: nada rola por trás, então a barra
  // inferior fixa não sobe/desce junto com painel ou rolagem (iOS).
  return (
    <div className="fixed inset-0 overflow-hidden overscroll-none bg-white [--go-map-attrib-bottom:calc(env(safe-area-inset-bottom,0px)+10.75rem)]">
        <MapView center={me ?? { lat: -15.78, lng: -47.93 }} zoom={me ? 15 : 4} markers={markers} polyline={offer?.route_polyline} routePoints={offer ? [{ lat: offer.pickup_lat, lng: offer.pickup_lng }, { lat: offer.dropoff_lat, lng: offer.dropoff_lng }] : undefined}
          fit={!!offer} padding={80} zones={zones} className="absolute inset-0 h-full"
          follow={following && !offer && me ? { position: me } : null}
          onUserPan={() => setFollowing(false)}>
          <PanTo target={me} nonce={recenter} />
        </MapView>

      {/* cabeçalho flutuante */}
      <div className="absolute inset-x-0 top-[var(--go-top-banner,0px)] z-10 mx-auto flex w-full max-w-xl items-start gap-3 px-4 pb-4 md:max-w-3xl md:px-6 md:pb-6 lg:max-w-5xl safe-top [--safe-top-pad:1rem] md:[--safe-top-pad:1.5rem]">
        <div className="glass flex min-w-0 flex-1 items-center gap-2 rounded-2xl p-2 pr-3 shadow-soft sm:gap-3 sm:pr-4">
          <Avatar url={avatarUrl} name={profile?.full_name} size={42} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">Olá, {(profile?.full_name ?? 'Entregador').split(' ')[0]}</p>
            <p className="flex items-center gap-1.5 text-xs text-brand-muted">
              <span className={`h-2 w-2 rounded-full ${online ? 'bg-emerald-500' : 'bg-black/25'}`} />
              {online ? 'Online' : 'Offline'} · Hoje <b className="text-brand-black"><AnimatedMoney cents={stats?.earnings_cents} hidden={hiddenValues} /></b>
            </p>
          </div>
          <span className={`flex shrink-0 items-center gap-1 text-caption font-semibold ${connected ? 'text-emerald-700' : 'text-red-600'}`}>
            <Signal className="h-3.5 w-3.5" /><span className="hidden min-[400px]:inline">{connected ? 'Conectado' : 'Sem conexão'}</span>
          </span>
          <EyeToggle hidden={hiddenValues} onToggle={toggleHiddenValues} className="-mr-2 text-brand-muted" />
        </div>
        {/* Sino e localização empilhados: o botão tinha top fixo sem somar
            a safe-area do iPhone e ficava por cima do sino. */}
        <div className="flex shrink-0 flex-col items-end gap-3">
          <NotificationBell to="/entregador/notificacoes" />
          <CenterButton onClick={locate} busy={locating} />
        </div>
      </div>

      {/* painel inferior recolhível: minimizado, o mapa fica inteiro e a
          oferta continua aparecendo por cima (OfferCard, z-40) */}
      {/* Painel rola por dentro (overscroll contido, sem arrastar a tela
          nem a barra inferior) e o respiro de baixo livra o fim da
          rolagem da barra fixa + safe-area. */}
      <div ref={panelRef}
        style={{
          height: panelDragH !== null ? `${panelDragH}px`
            : panelSnap === 'mid' ? '44dvh' : undefined,
        }}
        className={`absolute inset-x-0 bottom-0 z-10 mx-auto w-full max-w-xl rounded-t-4xl bg-white px-5 pt-2 md:max-w-2xl md:px-8 shadow-[0_-12px_40px_-20px_rgba(0,0,0,0.3)] ${panelDragH !== null ? 'overflow-hidden' : panelSnap === 'full' ? 'max-h-[68dvh] overflow-y-auto overscroll-contain' : 'overflow-hidden'} ${panelOpen ? 'pb-[calc(env(safe-area-inset-bottom,0px)+7.5rem)]' : 'pb-[calc(env(safe-area-inset-bottom,0px)+6.5rem)]'} ${panelAnimating ? 'transition-[height] duration-300 ease-out' : ''}`}>
        <button type="button" onClick={togglePanel} aria-expanded={panelSnap !== 'min'}
          onPointerDown={onPanelPointerDown} onPointerMove={onPanelPointerMove}
          onPointerUp={onPanelPointerUp} onPointerCancel={onPanelPointerUp}
          aria-label={panelSnap === 'full' ? 'Arraste para baixo ou toque para minimizar o painel e ver o mapa inteiro' : 'Arraste para cima ou toque para expandir o painel'}
          className="mx-auto flex w-full cursor-grab touch-none select-none flex-col items-center gap-0.5 py-2 text-brand-muted active:cursor-grabbing">
          <span aria-hidden className="h-1.5 w-12 rounded-full bg-black/15" />
          <span className="flex items-center gap-1 text-caption font-bold uppercase tracking-wide">
            {panelSnap === 'full' ? <><ChevronDown className="h-3.5 w-3.5" />Minimizar</> : <><ChevronUp className="h-3.5 w-3.5" />Expandir</>}
          </span>
        </button>
        {!panelOpen ? (
          <div className="cursor-grab touch-none select-none pb-1 active:cursor-grabbing"
            onPointerDown={onPanelPointerDown} onPointerMove={onPanelPointerMove}
            onPointerUp={onPanelPointerUp} onPointerCancel={onPanelPointerUp}>
            <p className="flex items-center justify-center gap-2 text-sm font-bold">
              <span className={`h-2.5 w-2.5 rounded-full ${activeId ? 'bg-brand-orange' : online ? 'bg-emerald-500' : 'bg-black/25'}`} />
              {activeDeliveries.length > 1 ? `${activeDeliveries.length} entregas em andamento` : activeId ? 'Entrega em andamento' : online ? 'Você está online · buscando entregas…' : 'Você está offline'}
            </p>
            {activeId && (
              <Link to={`/entregador/entrega/${activeId}`}
                onPointerDown={(e) => e.stopPropagation()}
                className="mx-auto mt-2 flex w-fit items-center gap-1 rounded-full bg-brand-black px-4 py-2 text-sm font-bold text-white">
                <Package className="h-4 w-4 text-brand-yellow" />
                Abrir entrega em andamento
                <ChevronRight className="h-4 w-4" />
              </Link>
            )}
            {msg && (
              <div className="mt-2"><Alert tone="red" icon={<AlertTriangle className="h-4 w-4" />}>{msg}</Alert></div>
            )}
          </div>
        ) : (<>
        {activeDeliveries.length > 0 && (
          <div className="space-y-2">
            {activeDeliveries.map((d, i) => (
              <Link key={d.id} to={`/entregador/entrega/${d.id}`} className="flex items-center gap-3 rounded-2xl bg-brand-black p-4 text-white">
                <Package className="h-6 w-6 shrink-0 text-brand-yellow" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">
                    {activeDeliveries.length > 1 ? `Entrega ${i + 1} de ${activeDeliveries.length}` : 'Entrega em andamento'}
                    {d.pickup_name ? ` · ${d.pickup_name}` : ''}
                  </span>
                  <span className="block truncate text-xs text-white/70">
                    {d.dropoff_district ? `Destino: ${d.dropoff_district}` : 'Toque para abrir a corrida'}
                    {d.courier_payout_cents != null ? ` · você recebe ${brl(d.courier_payout_cents)}` : ''}
                  </span>
                </span>
                <ChevronRight className="h-5 w-5 shrink-0" />
              </Link>
            ))}
            <p className="px-1 text-xs text-brand-muted">
              {canTakeMore
                ? `Você pode aceitar até ${maxActiveDeliveries} entregas ao mesmo tempo — cada uma é cobrada e paga separada.`
                : `Limite de ${maxActiveDeliveries} entregas ao mesmo tempo atingido. Finalize uma para aceitar outra.`}
            </p>
          </div>
        )}
        {canTakeMore && (
          <>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-display text-lg font-extrabold leading-tight">{online ? 'Você está online' : 'Você está offline'}</p>
                <p className="text-xs text-brand-muted">{online ? 'Recebendo ofertas perto de você' : 'Fique online para receber entregas'}</p>
              </div>
              <button type="button" role="switch" aria-checked={online} aria-label="Ficar online" disabled={busy} onClick={toggle}
                className={`relative h-9 w-16 shrink-0 rounded-full transition disabled:opacity-50 ${online ? 'bg-emerald-500' : 'bg-black/15'}`}>
                <span className={`absolute top-1 h-7 w-7 rounded-full bg-white shadow transition-all ${online ? 'left-8' : 'left-1'}`} />
              </button>
            </div>
            {online ? (
              <div className="mt-4 flex items-center gap-3 rounded-2xl bg-brand-orangeSoft p-4">
                <span className="relative grid h-11 w-11 shrink-0 place-items-center">
                  <span className="absolute inset-0 rounded-full bg-brand-orange/30 animate-radar" />
                  <Radar className="relative h-6 w-6 text-brand-orange" />
                </span>
                <div className="flex-1">
                  <p className="font-semibold">Buscando entregas…</p>
                  <p className="text-xs text-brand-muted">Avisamos aqui e por notificação quando chegar uma oferta.</p>
                </div>
                <Button variant="outline" size="sm" loading={busy} onClick={toggle}><Power className="h-4 w-4" />Offline</Button>
              </div>
            ) : (
              <Button size="lg" block variant="dark" loading={busy} onClick={toggle} className="mt-4">
                <Radar className="h-5 w-5" />Buscar entregas
              </Button>
            )}
          </>
        )}
        {!online && !activeId && (gpsPerm === 'denied' || gpsPerm === 'unsupported' || gpsTried)
          && courierGpsGate({ permission: gpsPerm, hasPosition: !!me, inDelivery: !!activeId }) !== 'ok' && (
          <CourierGpsRequiredCard denied={gpsPerm === 'denied'} busy={busy} onActivate={() => void toggle()} />
        )}
        {online && canTakeMore && pendingCount > 0 && (
          <Link to="/entregador/entregas?aba=pendentes"
            className="mt-3 flex items-center gap-3 rounded-2xl bg-brand-black p-4 text-white">
            <span className="relative shrink-0">
              <Radar className="h-6 w-6 text-brand-yellow" />
              <span aria-hidden className="absolute -right-2 -top-2 grid h-5 min-w-5 place-items-center rounded-full bg-brand-orange px-1 text-caption font-extrabold text-white">
                {pendingCount > 9 ? '9+' : pendingCount}
              </span>
            </span>
            <span className="flex-1 font-semibold">
              {pendingBadgeLabel(pendingCount)} aguardando aceite
            </span>
            <ChevronRight className="h-5 w-5" />
          </Link>
        )}
        {(msg || tracking.error || (online && tracking.stale)) && (
          <div className="mt-3"><Alert tone={msg ? 'red' : 'orange'} icon={<AlertTriangle className="h-4 w-4" />}>
            {msg ?? tracking.error ?? 'Localização desatualizada. Mantenha o app aberto e o GPS ligado.'}
          </Alert></div>
        )}
        {!activeId && (
          <div className="mt-4"><SubscriptionCard /></div>
        )}
        <div className="mt-4 grid grid-cols-4 gap-2 text-center">
          <Mini icon={<Wallet className="h-4 w-4" />} label="Ganhos hoje" value={hiddenValues ? HIDDEN_MONEY : brl(stats?.earnings_cents)} />
          <Mini icon={<Package className="h-4 w-4" />} label="Entregas" value={String(stats?.deliveries ?? 0)} />
          <Mini icon={<Clock className="h-4 w-4" />} label="Tempo online" value={fmtDuration(stats?.online_seconds ?? 0)} />
          <Mini icon={<Route className="h-4 w-4" />} label="Rodados" value={km(stats?.distance_m ?? 0)} />
        </div>
        {!activeId && !online && (
          <section className="mt-5">
            <h2 className="font-display text-base font-extrabold">Antes de começar</h2>
            <ul className="mt-1 divide-y divide-black/5">
              <CheckRow icon={<Bike className="h-5 w-5" />} label="Veículo" ok={!!vehicle}
                detail={vehicle ? `${vehicle.brand} ${vehicle.model} · ${vehicle.plate}` : 'Nenhum veículo cadastrado'} />
              <CheckRow icon={<BadgeCheck className="h-5 w-5" />} label="Documentos" ok={courier.approval_status === 'approved'}
                detail={courier.approval_status === 'approved' ? 'Cadastro aprovado' : 'Cadastro em análise'} />
              <CheckRow icon={<KeyRound className="h-5 w-5" />} label="Chave Pix" ok={!!courier.pix_key}
                detail={courier.pix_key ? 'Cadastrada para repasses' : 'Cadastre no Perfil para receber'} />
              <CheckRow icon={<MapPin className="h-5 w-5" />} label="Localização" ok={!!me}
                detail={me ? 'GPS localizado' : 'Ative o GPS para ficar online'} />
              <SoonRow icon={<Backpack className="h-5 w-5" />} label="Mochila térmica" />
              <SoonRow icon={<Trophy className="h-5 w-5" />} label="Taxa de aceitação" />
            </ul>
            {!!vehicle && courier.approval_status === 'approved' && !!courier.pix_key && !!me && (
              <Button size="lg" block variant="success" loading={busy} onClick={toggle} className="mt-3">
                <BadgeCheck className="h-5 w-5" />Tudo pronto — ficar online
              </Button>
            )}
          </section>
        )}
        {online && (
          <section className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-brand-bg p-4 opacity-70">
              <Flame className="h-5 w-5 text-brand-orange" />
              <p className="mt-2 text-sm font-bold">Alta demanda</p>
              <p className="text-xs text-brand-muted">Mapa de calor em breve</p>
            </div>
            {(() => {
              const ch = challenges.find((c) => !c.completed_at) ?? challenges[0];
              if (!ch) return (
                <div className="rounded-2xl bg-brand-bg p-4 opacity-70">
                  <Trophy className="h-5 w-5 text-brand-orange" />
                  <p className="mt-2 text-sm font-bold">Desafio do dia</p>
                  <p className="text-xs text-brand-muted">Nenhum desafio ativo agora</p>
                </div>
              );
              const done = !!ch.completed_at;
              const pct = Math.min(100, Math.round((ch.progress / ch.target_deliveries) * 100));
              return (
                <div className={`rounded-2xl p-4 ${done ? 'bg-emerald-50 ring-1 ring-emerald-200' : 'bg-brand-black text-white'}`}>
                  <Trophy className={`h-5 w-5 ${done ? 'text-emerald-700' : 'text-brand-yellow'}`} />
                  <p className="mt-2 text-sm font-bold">{done ? 'Desafio concluído! 🏆' : 'Desafio do dia'}</p>
                  <p className={`text-xs ${done ? 'text-emerald-700' : 'text-white/70'}`}>{ch.title}</p>
                  <p className={`mt-1 text-xs font-bold ${done ? 'text-emerald-700' : 'text-brand-yellow'}`}>
                    {ch.reward_kind === 'bonus' ? `Bônus de ${brl(ch.bonus_cents ?? 0)}` : ch.benefit_text}
                    {done && ch.reward_kind === 'bonus' ? ' creditado no saldo' : ''}
                  </p>
                  <div className={`mt-2 h-2 overflow-hidden rounded-full ${done ? 'bg-emerald-100' : 'bg-white/15'}`}>
                    <div className={`h-full rounded-full ${done ? 'bg-emerald-500' : 'bg-go-gradient'}`} style={{ width: `${pct}%` }} />
                  </div>
                  <p className={`mt-1 text-xs ${done ? 'text-emerald-700' : 'text-white/70'}`}>
                    {Math.min(ch.progress, ch.target_deliveries)} de {ch.target_deliveries} entregas
                    {!done && ` · até ${new Date(ch.ends_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
                  </p>
                </div>
              );
            })()}
          </section>
        )}
        </>)}
      </div>

      <AnimatePresence>
        {offer && callShowing && (
          <OfferCard key={offer.delivery_id} offer={offer}
            secondsLeft={callScreenSecondsLeft(callStartedAt, callNow)}
            pendingCount={pendingCount} onAccept={accept} onReject={reject} busy={busy} />
        )}
      </AnimatePresence>
      {/* Fase só-badge: ponto com quantas pendentes, toque reabre a chamada
          na hora; sem toque, ela volta sozinha em 10 s com o toque. */}
      {offer && canTakeMore && !callShowing && pendingCount > 0 && (
        <button type="button"
          onClick={() => { setCallCycle({ deliveryId: offer.delivery_id, startedAt: Date.now() }); setCallNow(Date.now()); }}
          aria-label={`${pendingBadgeLabel(pendingCount)} aguardando aceite. Toque para ver a chamada.`}
          className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+5.75rem)] z-30 mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-2 whitespace-nowrap rounded-full bg-brand-black px-4 py-2.5 text-sm font-bold text-white shadow-lift">
          <span className="relative grid h-6 min-w-6 place-items-center rounded-full bg-brand-orange px-1 text-caption font-extrabold">
            {pendingCount > 9 ? '9+' : pendingCount}
          </span>
          {pendingBadgeLabel(pendingCount)} aguardando aceite
        </button>
      )}
      {!callShowing && <BottomNav items={courierNav} action={courierAction} />}
    </div>
  );
}

function Mini({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-brand-bg px-1 py-2.5">
      <div className="mx-auto w-fit text-brand-orange">{icon}</div>
      <p className="mt-1 font-display text-sm font-bold leading-none">{value}</p>
      <p className="mt-1 text-caption text-brand-muted">{label}</p>
    </div>
  );
}
