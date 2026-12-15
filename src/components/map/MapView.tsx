/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, type ReactNode } from 'react';
import { AdvancedMarker, APIProvider, Map, useMap } from '@vis.gl/react-google-maps';
import { Bike, MapPinOff, Navigation, Store, MapPin } from 'lucide-react';
import { decodePolyline, type LatLng } from '@/lib/geo';
import { mapsKey } from '@/hooks/useCapabilities';
import { cn } from '@/lib/cn';

export type MarkerKind = 'store' | 'dest' | 'courier' | 'me' | 'courier-available' | 'courier-busy';
export interface MapMarker { id: string; position: LatLng; kind: MarkerKind; draggable?: boolean; onDragEnd?: (p: LatLng) => void }

const MAP_ID = (import.meta.env.VITE_GOOGLE_MAP_ID as string | undefined) || 'DEMO_MAP_ID';

export function MapsProvider({ children }: { children: ReactNode }) {
  if (!mapsKey) return <>{children}</>;
  return <APIProvider apiKey={mapsKey} language="pt-BR" region="BR" libraries={['places', 'geometry']}>{children}</APIProvider>;
}

function Pin({ kind }: { kind: MarkerKind }) {
  if (kind === 'me' || kind.startsWith('courier')) {
    const bg = kind === 'courier-available' ? 'bg-emerald-500' : kind === 'courier-busy' ? 'bg-amber-400' : 'bg-brand-black';
    return (
      <div className="relative">
        {kind === 'me' && <span className="absolute inset-0 -m-3 animate-ping rounded-full bg-brand-orange/30" />}
        <div className={`grid h-11 w-11 place-items-center rounded-full border-4 border-white text-white shadow-lg ${bg}`}>
          {kind === 'me' ? <Navigation className="h-5 w-5 fill-brand-orange text-brand-orange" /> : <Bike className="h-5 w-5" />}
        </div>
      </div>
    );
  }
  return (
    <div className={cn('grid h-11 w-11 place-items-center rounded-2xl border-4 border-white shadow-lg', kind === 'store' ? 'bg-go-gradient text-white' : 'bg-brand-black text-white')}>
      {kind === 'store' ? <Store className="h-5 w-5" /> : <MapPin className="h-5 w-5" />}
    </div>
  );
}

function RouteLine({ path }: { path: LatLng[] }) {
  const map = useMap();
  useEffect(() => {
    if (!map || path.length < 2) return;
    const g = (window as any).google;
    const halo = new g.maps.Polyline({ path, strokeColor: '#FFFFFF', strokeWeight: 9, strokeOpacity: 1, map });
    const line = new g.maps.Polyline({ path, strokeColor: '#FF5A00', strokeWeight: 5, strokeOpacity: 1, map });
    return () => { halo.setMap(null); line.setMap(null); };
  }, [map, path]);
  return null;
}

function FitBounds({ points, padding }: { points: LatLng[]; padding: number }) {
  const map = useMap();
  const key = points.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');
  useEffect(() => {
    if (!map || points.length === 0) return;
    if (points.length === 1) { map.panTo(points[0]); return; }
    const g = (window as any).google;
    const b = new g.maps.LatLngBounds();
    points.forEach((p) => b.extend(p));
    map.fitBounds(b, padding);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key]);
  return null;
}

export function MapUnavailable({ className, reason }: { className?: string; reason?: string }) {
  return (
    <div className={cn('grid place-items-center bg-[radial-gradient(circle_at_30%_20%,#fff3e8,transparent_60%),#F6F6F6] text-center', className)}>
      <div className="max-w-xs px-6">
        <MapPinOff className="mx-auto h-8 w-8 text-brand-muted" />
        <p className="mt-2 text-sm font-semibold">Mapa indisponível</p>
        <p className="mt-1 text-xs text-brand-muted">{reason ?? 'Configure VITE_GOOGLE_MAPS_API_KEY para ativar o Google Maps.'}</p>
      </div>
    </div>
  );
}

export function MapView({
  center, markers = [], polyline, path, className, zoom = 15, fit = true, padding = 60, children, onCenterChanged,
}: {
  center: LatLng; markers?: MapMarker[]; polyline?: string | null; path?: LatLng[]; className?: string; zoom?: number;
  fit?: boolean; padding?: number; children?: ReactNode; onCenterChanged?: (p: LatLng) => void;
}) {
  const route = useMemo(() => path ?? decodePolyline(polyline), [polyline, path]);
  if (!mapsKey) return <MapUnavailable className={className} />;
  const fitPoints = fit ? [...markers.map((m) => m.position), ...(route.length ? [route[0], route[route.length - 1]] : [])] : [];
  return (
    <div className={cn('relative overflow-hidden', className)}>
      <Map
        mapId={MAP_ID} defaultCenter={center} defaultZoom={zoom} gestureHandling="greedy" disableDefaultUI clickableIcons={false}
        className="h-full w-full"
        onCameraChanged={onCenterChanged ? (e) => onCenterChanged(e.detail.center) : undefined}
      >
        {markers.map((m) => (
          <AdvancedMarker key={m.id} position={m.position} draggable={m.draggable}
            onDragEnd={(e) => { const ll = e.latLng; if (ll && m.onDragEnd) m.onDragEnd({ lat: ll.lat(), lng: ll.lng() }); }}>
            <Pin kind={m.kind} />
          </AdvancedMarker>
        ))}
        {route.length > 1 && <RouteLine path={route} />}
        {fit && <FitBounds points={fitPoints} padding={padding} />}
      </Map>
      {children}
    </div>
  );
}

export function CenterButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label="Centralizar" className="glass grid h-12 w-12 place-items-center rounded-2xl shadow-soft">
      <Navigation className="h-5 w-5 text-brand-orange" />
    </button>
  );
}

/** Recentraliza o mapa quando `target` muda (usado no painel do motoboy). */
export function PanTo({ target, nonce }: { target: LatLng | null; nonce: number }) {
  const map = useMap();
  useEffect(() => { if (map && target) { map.panTo(target); map.setZoom(16); } }, [map, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
