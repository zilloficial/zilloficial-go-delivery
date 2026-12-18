import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as maplibregl from 'maplibre-gl';
import MapLibreGlDirections from '@maplibre/maplibre-gl-directions';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre v6 carrega o worker de um arquivo separado (maplibre-gl-worker.mjs)
// resolvido a partir do import.meta.url do bundle. Sem este import o Vite não
// emite o worker, a URL dá 404 e nenhum tile vetorial é processado (mapa em
// branco). O ?worker&url faz o Vite empacotar o worker e devolver a URL final.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { MapPinOff, Navigation, Store, MapPin, Plus, Minus } from 'lucide-react';
import { decodePolyline, haversine, type LatLng } from '@/lib/geo';
import { followCamera, interpolatePosition, shouldAnimateMarker } from '@/lib/mapFollow';
import { cn } from '@/lib/cn';
import { resolveMapStyle } from './basemapStyle';
import { isFinePointer, wheelAction } from './mapGestures';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export type MarkerKind = 'store' | 'dest' | 'courier' | 'courier-available' | 'courier-busy' | 'courier-offline'
  | 'me-available' | 'me-busy' | 'me-offline';
/** Marcador do motoboy por status: verde disponível, amarelo ocupado, vermelho offline. */
export const COURIER_MARKER: Record<'available' | 'busy' | 'offline', string> = {
  available: '/mascote/marcador_verde.webp',
  busy: '/mascote/marcador_amarelo.webp',
  offline: '/mascote/marcador_vermelho.webp',
};
export interface MapZone {
  id: string; name?: string; kind: 'circle' | 'polygon';
  center_lat?: number | null; center_lng?: number | null; radius_m?: number | null;
  polygon?: { lat: number; lng: number }[]; color?: string;
  /** Multiplicador do frete em bps (10000 = 1×); vira o rótulo "1,20x Coletas". */
  multiplier_bps?: number | null;
}
export interface MapMarker { id: string; position: LatLng; kind: MarkerKind; draggable?: boolean; onDragEnd?: (p: LatLng) => void; label?: string; title?: string; /** Rumo do GPS em graus (0 = norte), quando conhecido. */ heading?: number | null; /** Fila de entregas: 'current' = entrega da vez em destaque; 'queued' = as que ainda faltam, menores. */ emphasis?: 'current' | 'queued' }
export interface RouteInfo { distance_m: number; duration_s: number; source: 'osrm' | 'estimate' }

const MAP_STYLE = resolveMapStyle(import.meta.env.VITE_MAP_STYLE_URL as string | undefined);
const OSRM_URL = (import.meta.env.VITE_OSRM_URL as string | undefined) || 'https://router.project-osrm.org/route/v1';
const ORANGE = '#FF5A00';

const MapCtx = createContext<maplibregl.Map | null>(null);

export function MapsProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

function Pin({ kind, label, heading, emphasis }: { kind: MarkerKind; label?: string; heading?: number | null; emphasis?: 'current' | 'queued' }) {
  if (label) return (
    // Pino numerado da fila: a entrega da vez vai grande e laranja com
    // anel pulsante; as que ainda faltam vão menores e discretas, para o
    // entregador enxergar o que resta sem confundir com a da vez.
    <div className={cn('relative grid cursor-grab place-items-center rounded-full border-4 border-white font-display font-extrabold text-white shadow-lg active:cursor-grabbing',
      emphasis === 'current'
        ? 'h-12 w-12 bg-go-gradient text-base ring-4 ring-brand-orange/40'
        : emphasis === 'queued'
          ? 'h-9 w-9 bg-brand-black/70 text-xs'
          : 'h-11 w-11 bg-brand-black text-sm')}>
      {emphasis === 'current' && <span className="absolute inset-0 animate-ping rounded-full bg-brand-orange/30" />}
      <span className="relative">{label}</span>
    </div>
  );
  if (kind.startsWith('courier') || kind.startsWith('me-')) {
    // Mesma arte de moto aprovada por status; a do próprio motoboy (me-*)
    // vai um pouco maior, com anel pulsante na base para ele se achar no
    // mapa, e setinha de rumo quando o GPS informa a direção.
    const status = kind.endsWith('available') ? 'available'
      : kind.endsWith('offline') ? 'offline' : 'busy';
    const self = kind.startsWith('me-');
    const alt = self
      ? `Você · ${status === 'available' ? 'disponível' : status === 'offline' ? 'offline' : 'em entrega'}`
      : status === 'available' ? 'Motoboy disponível'
        : status === 'offline' ? 'Motoboy offline' : 'Motoboy ocupado';
    const img = <img src={COURIER_MARKER[status]} alt={alt} draggable={false}
      className={cn('w-auto select-none drop-shadow-[0_4px_6px_rgba(0,0,0,0.35)]', self ? 'h-16' : 'h-14')} />;
    if (!self) return img;
    return (
      <div className="relative">
        <span className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-1/3">
          <span className="block h-3 w-10 animate-ping rounded-full bg-brand-orange/35" />
        </span>
        <span className="absolute bottom-0 left-1/2 h-2.5 w-8 -translate-x-1/2 translate-y-1/3 rounded-full border-2 border-white bg-brand-orange/70 shadow" />
        {img}
        {heading != null && Number.isFinite(heading) && (
          <span className="absolute -right-1 top-0 grid h-6 w-6 place-items-center rounded-full border-2 border-white bg-brand-black shadow-lg"
            aria-label={`Direção ${Math.round(heading)} graus`}>
            <Navigation className="h-3.5 w-3.5 fill-brand-orange text-brand-orange"
              style={{ transform: `rotate(${heading}deg)` }} />
          </span>
        )}
      </div>
    );
  }
  return (
    <div className={cn('grid h-11 w-11 place-items-center rounded-2xl border-4 border-white shadow-lg', kind === 'store' ? 'bg-go-gradient text-white' : 'bg-brand-black text-white')}>
      {kind === 'store' ? <Store className="h-5 w-5" /> : <MapPin className="h-5 w-5" />}
    </div>
  );
}

/** Legenda dos marcadores do motoboy (ícone + significado). */
export function CourierLegend({ counts, className }: {
  counts?: { available?: number; busy?: number; offline?: number }; className?: string;
}) {
  const item = (src: string, label: string, n?: number) => (
    <p className="flex items-center gap-2">
      <img src={src} alt="" className="h-7 w-auto" /> {label}{n != null ? ` · ${n}` : ''}
    </p>
  );
  return (
    <div className={cn('space-y-1 text-xs font-semibold', className)}>
      {item(COURIER_MARKER.available, 'Disponível', counts?.available)}
      {item(COURIER_MARKER.busy, 'Ocupado', counts?.busy)}
      {item(COURIER_MARKER.offline, 'Offline (última posição)', counts?.offline)}
    </div>
  );
}

export function MapUnavailable({ className, reason }: { className?: string; reason?: string }) {
  return (
    <div className={cn('grid place-items-center bg-[radial-gradient(circle_at_30%_20%,#fff3e8,transparent_60%),#F6F6F6] text-center', className)}>
      <div className="max-w-xs px-6">
        <MapPinOff className="mx-auto h-8 w-8 text-brand-muted" />
        <p className="mt-2 text-sm font-semibold">Mapa indisponível</p>
        <p className="mt-1 text-xs text-brand-muted">{reason ?? 'Não foi possível carregar o mapa agora.'}</p>
      </div>
    </div>
  );
}

const FALLBACK_SRC = 'go-route-fallback';

function drawFallbackLine(map: maplibregl.Map, pts: LatLng[], dashed: boolean) {
  const data = {
    type: 'Feature' as const,
    geometry: { type: 'LineString' as const, coordinates: pts.map((p) => [p.lng, p.lat]) },
    properties: {},
  };
  const src = map.getSource(FALLBACK_SRC) as maplibregl.GeoJSONSource | undefined;
  if (src) { src.setData(data as never); return; }
  map.addSource(FALLBACK_SRC, { type: 'geojson', data: data as never });
  map.addLayer({
    id: `${FALLBACK_SRC}-casing`, type: 'line', source: FALLBACK_SRC,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#FFFFFF', 'line-width': 9 },
  });
  map.addLayer({
    id: FALLBACK_SRC, type: 'line', source: FALLBACK_SRC,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ORANGE, 'line-width': 5, ...(dashed ? { 'line-dasharray': [1.5, 1.5] } : {}) },
  });
}

function removeFallbackLine(map: maplibregl.Map) {
  for (const id of [FALLBACK_SRC, `${FALLBACK_SRC}-casing`]) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(FALLBACK_SRC)) map.removeSource(FALLBACK_SRC);
}

const ZONES_SRC = 'go-zones';
function zoneRing(z: MapZone): [number, number][] | null {
  if (z.kind === 'polygon') {
    const pts = (z.polygon ?? []).map((p) => [p.lng, p.lat] as [number, number]);
    return pts.length >= 3 ? [...pts, pts[0]] : null;
  }
  if (z.center_lat == null || z.center_lng == null || !z.radius_m) return null;
  const ring: [number, number][] = [];
  const dLat = z.radius_m / 110540;
  const dLng = z.radius_m / (111320 * Math.cos(z.center_lat * Math.PI / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    ring.push([z.center_lng + dLng * Math.cos(a), z.center_lat + dLat * Math.sin(a)]);
  }
  return ring;
}
/** Área aproximada (m²) — desenha a maior primeiro, a menor fica legível por cima. */
function zoneAreaM2(z: MapZone): number {
  if (z.kind === 'circle' && z.radius_m) return Math.PI * z.radius_m * z.radius_m;
  const poly = z.polygon ?? [];
  if (poly.length < 3) return 0;
  const lat0 = poly[0]!.lat * Math.PI / 180;
  const pts = poly.map((p) => ({ x: p.lng * 111320 * Math.cos(lat0), y: p.lat * 110540 }));
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += (pts[j]!.x + pts[i]!.x) * (pts[j]!.y - pts[i]!.y);
  }
  return Math.abs(a / 2);
}
function zoneLabelPoint(z: MapZone): [number, number] | null {
  if (z.kind === 'circle') {
    return z.center_lat != null && z.center_lng != null ? [z.center_lng, z.center_lat] : null;
  }
  const poly = z.polygon ?? [];
  if (poly.length < 3) return null;
  const lat = poly.reduce((s, p) => s + p.lat, 0) / poly.length;
  const lng = poly.reduce((s, p) => s + p.lng, 0) / poly.length;
  return [lng, lat];
}
/** Rótulos HTML das zonas por mapa (o basemap raster não tem glyphs p/ symbol). */
const zoneLabels = new WeakMap<maplibregl.Map, maplibregl.Marker[]>();
function drawZoneLabels(map: maplibregl.Map, zones: MapZone[]) {
  for (const m of zoneLabels.get(map) ?? []) m.remove();
  const markers: maplibregl.Marker[] = [];
  const placed: [number, number][] = [];
  // Menor primeiro: ela fica no centro; a maior concêntrica é deslocada.
  for (const z of [...zones].sort((a, b) => zoneAreaM2(a) - zoneAreaM2(b))) {
    if (z.multiplier_bps == null) continue;
    let at = zoneLabelPoint(z);
    if (!at) continue;
    // Zonas concêntricas (ex.: Centro dentro do Anel): o rótulo da maior
    // sobe em direção à borda para não ficar atrás do rótulo da menor.
    if (placed.some(([lng, lat]) => Math.abs(lng - at![0]) < 1e-6 && Math.abs(lat - at![1]) < 1e-6)) {
      const liftM = z.kind === 'circle' && z.radius_m ? z.radius_m * 0.55 : 800;
      at = [at[0], at[1] + liftM / 110540];
    }
    placed.push(zoneLabelPoint(z)!);
    const el = document.createElement('div');
    el.className = 'go-zone-label';
    el.style.cssText = 'pointer-events:none;text-align:center;color:#1c1917;'
      + 'font-family:inherit;line-height:1.1;'
      + 'text-shadow:0 0 4px rgba(255,255,255,.9),0 0 4px rgba(255,255,255,.9),0 1px 2px rgba(255,255,255,.8)';
    const mult = document.createElement('div');
    mult.textContent = `${(z.multiplier_bps / 10000).toFixed(2).replace('.', ',')}x`;
    mult.style.cssText = 'font-size:20px;font-weight:800;letter-spacing:-0.02em';
    const sub = document.createElement('div');
    sub.textContent = 'Coletas';
    sub.style.cssText = 'font-size:12px;font-weight:700';
    el.append(mult, sub);
    markers.push(new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(at).addTo(map));
  }
  zoneLabels.set(map, markers);
}
function drawZones(map: maplibregl.Map, zones: MapZone[]) {
  const sorted = [...zones].sort((a, b) => zoneAreaM2(b) - zoneAreaM2(a));
  const features = sorted.flatMap((z) => {
    const ring = zoneRing(z);
    return ring ? [{ type: 'Feature' as const,
      geometry: { type: 'Polygon' as const, coordinates: [ring] },
      properties: { color: z.color || ORANGE, name: z.name ?? '' } }] : [];
  });
  const data = { type: 'FeatureCollection' as const, features };
  const src = map.getSource(ZONES_SRC) as maplibregl.GeoJSONSource | undefined;
  if (src) { src.setData(data as never); drawZoneLabels(map, sorted); return; }
  map.addSource(ZONES_SRC, { type: 'geojson', data: data as never });
  map.addLayer({ id: `${ZONES_SRC}-fill`, type: 'fill', source: ZONES_SRC,
    paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.34 } });
  map.addLayer({ id: ZONES_SRC, type: 'line', source: ZONES_SRC,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 2 } });
  drawZoneLabels(map, sorted);
}

export function MapView({
  center, markers = [], polyline, path, routePoints, onRouteInfo, className, zoom = 15, fit = true, padding = 60, maxFitZoom = 15, children, onCenterChanged, onMapClick, zones = [], follow, onUserPan,
}: {
  center: LatLng; markers?: MapMarker[]; polyline?: string | null; path?: LatLng[]; zones?: MapZone[];
  /** Pontos coleta→entrega: desenha a rota real pelas ruas (OSRM via maplibre-gl-directions). */
  routePoints?: LatLng[]; onRouteInfo?: (info: RouteInfo) => void;
  className?: string; zoom?: number; fit?: boolean; padding?: number; /** Teto do zoom ao enquadrar: marcadores próximos não fecham demais (cidade/bairro visível). */ maxFitZoom?: number; children?: ReactNode; onCenterChanged?: (p: LatLng) => void; onMapClick?: (p: LatLng) => void;
  /** Seguir em tempo real: câmera acompanha a posição (com rumo, quando
   *  houver). `include` = coleta/destino para enquadrar junto quando perto.
   *  Null = mapa livre (arrastar pausa; quem chama mostra "Seguir entregador"). */
  follow?: { position: LatLng; heading?: number | null; include?: LatLng[] } | null;
  /** Usuário arrastou o mapa: quem chama pode pausar o seguir. */
  onUserPan?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<Map<string, { marker: maplibregl.Marker; root: Root; anim?: number }>>(new Map());
  const directionsRef = useRef<MapLibreGlDirections | null>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [failed, setFailed] = useState(false);
  const centerRef = useRef(center);
  const onCenterRef = useRef(onCenterChanged);
  onCenterRef.current = onCenterChanged;
  const onRouteRef = useRef(onRouteInfo);
  onRouteRef.current = onRouteInfo;
  const onClickRef = useRef(onMapClick);
  onClickRef.current = onMapClick;
  const onUserPanRef = useRef(onUserPan);
  onUserPanRef.current = onUserPan;
  const dragRef = useRef(new Map<string, ((p: LatLng) => void) | undefined>());
  markers.forEach((m) => dragRef.current.set(m.id, m.onDragEnd));

  const fallbackPath = useMemo(() => path ?? decodePolyline(polyline), [polyline, path]);
  const routeKey = routePoints && routePoints.length >= 2
    ? routePoints.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|') : '';
  const fallbackKey = fallbackPath.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|');

  // cria o mapa uma vez
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    let m: maplibregl.Map;
    try {
      m = new maplibregl.Map({
        container: containerRef.current,
        style: MAP_STYLE,
        center: [centerRef.current.lng, centerRef.current.lat],
        zoom,
        attributionControl: { compact: true },
        // Desktop: rodinha rola a página/modal, não o zoom do mapa
        // (Ctrl+rodinha e botões +/− continuam dando zoom). Toque intacto.
        scrollZoom: !isFinePointer(window.matchMedia.bind(window)),
      });
    } catch { setFailed(true); return; }
    mapRef.current = m;
    // Ctrl/Cmd+rodinha = zoom no desktop (a rodinha pura rola a página).
    const onWheel = (e: WheelEvent) => {
      if (wheelAction(e) !== 'zoom') return;
      e.preventDefault();
      const rect = containerRef.current?.getBoundingClientRect();
      const around = rect
        ? m.unproject([e.clientX - rect.left, e.clientY - rect.top])
        : m.getCenter();
      m.easeTo({ zoom: m.getZoom() + (e.deltaY < 0 ? 1 : -1), around, duration: 200 });
    };
    containerRef.current.addEventListener('wheel', onWheel, { passive: false });
    // Erros isolados de tile/fonte/glyph são normais (ex.: tile fora da área
    // coberta) e NÃO derrubam o mapa — m.loaded() fica false até todos os
    // tiles da tela carregarem, então usar isso como critério trocava o mapa
    // inteiro pelo fallback no primeiro erro. Só mostramos "Mapa
    // indisponível" se o style realmente não carregar no prazo (rede/style
    // fora do ar) ou se o construtor falhar (WebGL indisponível, acima).
    let styleReady = false;
    const failTimer = window.setTimeout(() => { if (!styleReady) setFailed(true); }, 15000);
    const markReady = () => { styleReady = true; window.clearTimeout(failTimer); setMap(m); };
    m.on('error', (e) => { console.warn('[mapa]', e.error?.message ?? e); });
    m.on('style.load', markReady);
    m.on('load', markReady);
    m.on('click', (e) => onClickRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    m.on('moveend', () => {
      const c = m.getCenter();
      onCenterRef.current?.({ lat: c.lat, lng: c.lng });
    });
    m.on('dragstart', () => onUserPanRef.current?.());
    // Se o container nasceu sem tamanho (card ainda montando, aba oculta),
    // o canvas fica com tamanho errado e nada desenha. Redimensiona sempre
    // que o container mudar de tamanho.
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => m.resize())
      : null;
    resizeObserver?.observe(containerRef.current);
    requestAnimationFrame(() => m.resize());
    // Voltou do background (outro app/configurações de localização): no
    // iOS o canvas WebGL volta em branco e o mapa não repinta sozinho.
    // Resize + repaint na retomada, sem recarregar a página.
    const repaint = () => {
      requestAnimationFrame(() => { m.resize(); m.triggerRepaint(); });
    };
    window.addEventListener('go:resume', repaint);
    // Contexto WebGL perdido (memória/GPU retomada pelo iOS): tenta
    // restaurar; se não voltar em 2,5 s, recarrega uma vez buscando a
    // versão atual (trava anti-loop) em vez de mapa branco para sempre.
    const canvas = m.getCanvas();
    let contextTimer: number | undefined;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextTimer = window.setTimeout(() => {
        void import('@/lib/recovery').then((r) => r.autoReloadOnce());
      }, 2500);
    };
    const onContextRestored = () => { window.clearTimeout(contextTimer); repaint(); };
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    const markersMap = markersRef.current;
    return () => {
      window.clearTimeout(failTimer);
      window.clearTimeout(contextTimer);
      window.removeEventListener('go:resume', repaint);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      resizeObserver?.disconnect();
      containerRef.current?.removeEventListener('wheel', onWheel);
      markersMap.forEach(({ marker, root, anim }) => { if (anim) cancelAnimationFrame(anim); marker.remove(); root.unmount(); });
      markersMap.clear();
      directionsRef.current?.destroy();
      directionsRef.current = null;
      m.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // marcadores
  const markersKey = markers.map((m) => `${m.id}:${m.kind}:${m.label ?? ''}:${m.emphasis ?? ''}:${m.title ?? ''}:${m.position.lat.toFixed(5)},${m.position.lng.toFixed(5)}:${m.draggable ? 1 : 0}:${m.heading == null ? '' : Math.round(m.heading / 10)}`).join('|');
  useEffect(() => {
    if (!map) return;
    const current = markersRef.current;
    const seen = new Set<string>();
    for (const mk of markers) {
      seen.add(mk.id);
      const existing = current.get(mk.id);
      if (existing) {
        // Entregador desliza da posição antiga à nova (GPS chega a cada
        // poucos segundos) em vez de pular; salto grande vai direto.
        const ll = existing.marker.getLngLat();
        const from = { lat: ll.lat, lng: ll.lng };
        if (existing.anim) cancelAnimationFrame(existing.anim);
        if ((mk.kind.startsWith('courier') || mk.kind.startsWith('me-')) && shouldAnimateMarker(from, mk.position)) {
          const start = performance.now();
          const step = (now: number) => {
            const t = Math.min(1, (now - start) / 900);
            const p = interpolatePosition(from, mk.position, t);
            existing.marker.setLngLat([p.lng, p.lat]);
            if (t < 1) existing.anim = requestAnimationFrame(step);
          };
          existing.anim = requestAnimationFrame(step);
        } else {
          existing.marker.setLngLat([mk.position.lng, mk.position.lat]);
        }
        existing.root.render(<Pin kind={mk.kind} label={mk.label} heading={mk.heading} emphasis={mk.emphasis} />);
        const el = existing.marker.getElement();
        if (mk.title) {
          el.title = mk.title;
          const popup = existing.marker.getPopup();
          if (popup) popup.setText(mk.title);
          else {
            existing.marker.setPopup(new maplibregl.Popup({ offset: 56, closeButton: false }).setText(mk.title));
            el.addEventListener('click', () => existing.marker.togglePopup());
          }
        }
      } else {
        const el = document.createElement('div');
        if (mk.title) el.title = mk.title;
        const root = createRoot(el);
        root.render(<Pin kind={mk.kind} label={mk.label} heading={mk.heading} emphasis={mk.emphasis} />);
        const marker = new maplibregl.Marker({
          element: el, draggable: !!mk.draggable,
          // ponta inferior do marcador do mascote aponta a posição exata
          anchor: mk.kind.startsWith('courier') || mk.kind.startsWith('me-') ? 'bottom' : 'center',
        })
          .setLngLat([mk.position.lng, mk.position.lat])
          .addTo(map);
        if (mk.title) {
          marker.setPopup(new maplibregl.Popup({ offset: 56, closeButton: false })
            .setText(mk.title));
          el.addEventListener('click', () => marker.togglePopup());
        }
        marker.on('dragend', () => {
          const ll = marker.getLngLat();
          dragRef.current.get(mk.id)?.({ lat: ll.lat, lng: ll.lng });
        });
        current.set(mk.id, { marker, root });
      }
    }
    for (const [id, entry] of current) {
      if (!seen.has(id)) { if (entry.anim) cancelAnimationFrame(entry.anim); entry.marker.remove(); entry.root.unmount(); current.delete(id); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, markersKey]);

  // zonas de dinâmica desenhadas (círculo/polígono)
  const zonesKey = JSON.stringify(zones);
  useEffect(() => {
    if (!map) return;
    drawZones(map, JSON.parse(zonesKey) as MapZone[]);
  }, [map, zonesKey]);

  // rota real pelas ruas (OSRM público) com fallback honesto
  useEffect(() => {
    if (!map) return;
    let cancelled = false;
    if (!routeKey) {
      directionsRef.current?.clear();
      if (fallbackPath.length > 1) drawFallbackLine(map, fallbackPath, false);
      else removeFallbackLine(map);
      return;
    }
    const pts = routeKey.split('|').map((s) => {
      const [lat, lng] = s.split(',').map(Number);
      return { lat, lng };
    });
    if (!directionsRef.current) {
      const directions = new MapLibreGlDirections(map, {
        api: OSRM_URL,
        profile: 'driving',
        requestOptions: { overview: 'full', geometries: 'geojson' },
        requestTimeout: 8000,
      });
      directions.interactive = false;
      // identidade GO: linha laranja com contorno branco; pontos do plugin ocultos (usamos os pinos do app)
      const paint: [string, string, unknown][] = [
        ['maplibre-gl-directions-routeline', 'line-color', ORANGE],
        ['maplibre-gl-directions-routeline', 'line-width', 5],
        ['maplibre-gl-directions-routeline-casing', 'line-color', '#FFFFFF'],
        ['maplibre-gl-directions-routeline-casing', 'line-width', 9],
        ['maplibre-gl-directions-alt-routeline', 'line-opacity', 0],
        ['maplibre-gl-directions-alt-routeline-casing', 'line-opacity', 0],
        ['maplibre-gl-directions-snapline', 'line-opacity', 0],
        ['maplibre-gl-directions-waypoint', 'circle-opacity', 0],
        ['maplibre-gl-directions-waypoint', 'circle-stroke-opacity', 0],
        ['maplibre-gl-directions-waypoint-casing', 'circle-opacity', 0],
        ['maplibre-gl-directions-snappoint', 'circle-opacity', 0],
        ['maplibre-gl-directions-snappoint', 'circle-stroke-opacity', 0],
        ['maplibre-gl-directions-snappoint-casing', 'circle-opacity', 0],
        ['maplibre-gl-directions-hoverpoint', 'circle-opacity', 0],
        ['maplibre-gl-directions-hoverpoint-casing', 'circle-opacity', 0],
      ];
      for (const [layer, prop, value] of paint) {
        if (map.getLayer(layer)) map.setPaintProperty(layer, prop as never, value as never);
      }
      directions.on('fetchroutesend', (e) => {
        if (cancelled) return;
        const route = e.data?.directions?.routes?.[0] as { distance?: number; duration?: number } | undefined;
        if (route && typeof route.distance === 'number') {
          removeFallbackLine(map);
          onRouteRef.current?.({ distance_m: route.distance, duration_s: route.duration ?? 0, source: 'osrm' });
        } else {
          // OSRM falhou: linha da cotação se houver, senão reta tracejada + estimativa
          const line = fallbackPath.length > 1 ? fallbackPath : pts;
          drawFallbackLine(map, line, fallbackPath.length <= 1);
          const straight = pts.slice(1).reduce((acc, p, i) => acc + haversine(pts[i], p), 0);
          const est = Math.round(straight * 1.3);
          onRouteRef.current?.({ distance_m: est, duration_s: Math.round(est / 8.3), source: 'estimate' });
        }
      });
      directionsRef.current = directions;
    }
    directionsRef.current.setWaypoints(pts.map((p) => [p.lng, p.lat] as [number, number])).catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, routeKey, fallbackKey]);

  // enquadramento (só sem seguir: com o seguir ligado, quem manda na
  // câmera é o efeito abaixo — os dois brigando faziam o mapa não
  // acompanhar o entregador)
  const fitPoints = fit && !follow
    ? [...markers.map((m) => m.position), ...(routePoints ?? []), ...(fallbackPath.length ? [fallbackPath[0], fallbackPath[fallbackPath.length - 1]] : [])]
    : [];
  const fitKey = fitPoints.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');
  useEffect(() => {
    if (!map || !fit || fitPoints.length === 0) return;
    if (fitPoints.length === 1) { map.easeTo({ center: [fitPoints[0].lng, fitPoints[0].lat], zoom: Math.min(map.getZoom(), maxFitZoom), duration: 400 }); return; }
    const b = new maplibregl.LngLatBounds();
    fitPoints.forEach((p) => b.extend([p.lng, p.lat]));
    map.fitBounds(b, { padding, maxZoom: maxFitZoom, duration: 400 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, fitKey]);

  // seguir em tempo real: câmera acompanha o entregador a cada posição
  // nova, com movimento suave. Destino perto enquadra junto; longe,
  // centra nele. Com rumo (navegação), gira o mapa na direção dele.
  const followKey = follow
    ? `${follow.position.lat.toFixed(5)},${follow.position.lng.toFixed(5)}:${follow.heading == null ? '' : Math.round(follow.heading / 10)}:${(follow.include ?? []).map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|')}`
    : '';
  useEffect(() => {
    if (!map || !follow) return;
    const cam = followCamera(follow.position, follow.include ?? [], map.getZoom(), { heading: follow.heading });
    if (cam.mode === 'fit') {
      const b = new maplibregl.LngLatBounds();
      cam.points.forEach((p) => b.extend([p.lng, p.lat]));
      map.fitBounds(b, { padding, maxZoom: 16, duration: 900 });
    } else {
      map.easeTo({
        center: [cam.center.lng, cam.center.lat],
        zoom: cam.zoom,
        ...(follow.heading != null && Number.isFinite(follow.heading) ? { bearing: follow.heading } : {}),
        duration: 900,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, followKey]);

  if (failed) return <MapUnavailable className={className} />;
  return (
    <div className={cn('relative overflow-hidden', className)}>
      <div ref={containerRef} className="h-full w-full" />
      {/* Zoom +/− só no desktop (mouse): a rodinha rola a página. */}
      <div className="absolute bottom-3 left-3 z-10 hidden flex-col overflow-hidden rounded-xl bg-white shadow-soft [@media(pointer:fine)]:flex">
        <button type="button" aria-label="Aumentar zoom" title="Aumentar zoom (ou Ctrl+rodinha)"
          onClick={() => mapRef.current?.zoomIn()}
          className="grid h-10 w-10 place-items-center text-brand-black hover:bg-black/5"><Plus className="h-5 w-5" /></button>
        <button type="button" aria-label="Diminuir zoom" title="Diminuir zoom (ou Ctrl+rodinha)"
          onClick={() => mapRef.current?.zoomOut()}
          className="grid h-10 w-10 place-items-center border-t border-black/10 text-brand-black hover:bg-black/5"><Minus className="h-5 w-5" /></button>
      </div>
      <MapCtx.Provider value={map}>{children}</MapCtx.Provider>
    </div>
  );
}

export function CenterButton({ onClick, busy = false }: { onClick: () => void; busy?: boolean }) {
  return (
    <button onClick={onClick} disabled={busy} aria-label="Minha localização" aria-busy={busy}
      className="glass grid h-12 min-h-[44px] w-12 min-w-[44px] place-items-center rounded-2xl shadow-soft disabled:opacity-60">
      <Navigation className={`h-5 w-5 text-brand-orange ${busy ? 'animate-pulse' : ''}`} />
    </button>
  );
}

/**
 * Centraliza o mapa em `target` com zoom de bairro a cada novo `nonce`
 * (toque no botão de localização ou primeira posição conhecida).
 * Sem target não faz nada — quem chama pede o GPS e avisa se não der.
 */
export function PanTo({ target, nonce }: { target: LatLng | null; nonce: number }) {
  const map = useContext(MapCtx);
  useEffect(() => {
    if (map && target) map.easeTo({ center: [target.lng, target.lat], zoom: 15, duration: 500 });
  }, [map, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
