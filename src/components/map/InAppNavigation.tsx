import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowUp, CornerUpLeft, CornerUpRight, Flag, Loader2,
  Navigation, RotateCw, Undo2,
} from 'lucide-react';
import { MapView, type MapMarker } from './MapView';
import { openGoogleMaps, openWaze, type LatLng } from '@/lib/geo';
import { fetchNavRoute, nextInstruction, shouldRecalculate, type NavRoute, type NavStep } from '@/lib/navigation';
import { km, minutes } from '@/lib/format';
import { cn } from '@/lib/cn';

function ManeuverIcon({ step }: { step: NavStep | null }) {
  const cls = 'h-9 w-9 shrink-0 text-brand-orange';
  if (!step) return <Navigation className={cls} />;
  if (step.maneuverType === 'arrive') return <Flag className={cls} />;
  if (step.modifier === 'uturn') return <Undo2 className={cls} />;
  if (step.maneuverType === 'roundabout' || step.maneuverType === 'rotary') return <RotateCw className={cls} />;
  if (step.modifier?.includes('left')) return <CornerUpLeft className={cls} />;
  if (step.modifier?.includes('right')) return <CornerUpRight className={cls} />;
  return <ArrowUp className={cls} />;
}

/**
 * Navegação dentro do próprio app: rota pelas ruas (OSRM, mesma fonte do
 * preço), próxima instrução, distância/tempo restantes, mapa seguindo a
 * posição com rumo e recálculo ao sair da rota. Google Maps/Waze ficam como
 * opção secundária no rodapé — o padrão é não sair do GO Delivery.
 */
export function InAppNavigation({ destination, destinationLabel, destinationKind, position, heading, onClose }: {
  destination: LatLng;
  destinationLabel: string;
  destinationKind: 'store' | 'dest';
  position: LatLng | null;
  heading: number | null;
  onClose: () => void;
}) {
  const [route, setRoute] = useState<NavRoute | null>(null);
  const [failed, setFailed] = useState(false);
  const [recalculating, setRecalculating] = useState(false);
  const [following, setFollowing] = useState(true);
  const lastFetchAt = useRef(0);
  const routeRef = useRef<NavRoute | null>(null);
  routeRef.current = route;
  const destKey = `${destination.lat.toFixed(5)},${destination.lng.toFixed(5)}`;

  // busca inicial (assim que houver GPS) e recálculo ao sair da rota
  useEffect(() => {
    if (!position) return;
    const now = Date.now();
    const offRoute = routeRef.current ? shouldRecalculate(position, routeRef.current.path) : false;
    if (routeRef.current && !offRoute) return;
    if (now - lastFetchAt.current < 8000) return;
    lastFetchAt.current = now;
    let cancelled = false;
    if (routeRef.current) setRecalculating(true);
    fetchNavRoute(position, destination)
      .then((r) => {
        if (cancelled) return;
        if (r) { setRoute(r); setFailed(false); }
        else if (!routeRef.current) setFailed(true);
      })
      .catch(() => { if (!cancelled && !routeRef.current) setFailed(true); })
      .finally(() => { if (!cancelled) setRecalculating(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position?.lat, position?.lng, destKey]);

  const info = useMemo(
    () => (route && position ? nextInstruction(route, position, destination) : null),
    [route, position, destination],
  );

  const markers: MapMarker[] = [{ id: 'dest', kind: destinationKind, position: destination, title: destinationLabel }];
  if (position) markers.push({ id: 'me', kind: 'me-busy', position, heading });

  return (
    <div className="fixed inset-0 z-50 bg-white" role="dialog" aria-label={`Rota até ${destinationLabel}`}>
      <MapView
        center={position ?? destination}
        zoom={16}
        fit={false}
        markers={markers}
        path={route?.path}
        follow={following && position ? { position, heading } : null}
        onUserPan={() => setFollowing(false)}
        className="h-full w-full [--go-map-attrib-bottom:9.5rem]"
      />

      {/* próxima instrução */}
      <div className="absolute inset-x-3 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] rounded-3xl bg-brand-black p-4 text-white shadow-lift">
        <div className="flex items-center gap-3">
          <button onClick={onClose} aria-label="Fechar rota"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white/10">
            <ArrowLeft className="h-5 w-5" />
          </button>
          {!position ? (
            <p className="flex items-center gap-2 font-semibold">
              <Loader2 className="h-5 w-5 animate-spin text-brand-orange" />
              Aguardando seu GPS para traçar a rota…
            </p>
          ) : failed ? (
            <p className="font-semibold">Não consegui traçar a rota agora. Confira a conexão — ou abra no Maps/Waze abaixo.</p>
          ) : !route || !info ? (
            <p className="flex items-center gap-2 font-semibold">
              <Loader2 className="h-5 w-5 animate-spin text-brand-orange" />
              Traçando rota pelas ruas…
            </p>
          ) : info.arrived ? (
            <>
              <Flag className="h-9 w-9 shrink-0 text-brand-orange" />
              <div className="min-w-0">
                <p className="text-lg font-extrabold leading-tight">Você chegou</p>
                <p className="truncate text-sm text-white/70">{destinationLabel}</p>
              </div>
            </>
          ) : (
            <>
              <ManeuverIcon step={info.step} />
              <div className="min-w-0">
                <p className="text-lg font-extrabold leading-tight">
                  {info.step ? info.step.instruction : `Siga até ${destinationLabel}`}
                </p>
                <p className="text-sm text-white/70">
                  {info.step ? `em ${km(info.distanceToStep_m)}` : km(info.distanceToStep_m)}
                  {recalculating ? ' · recalculando…' : ''}
                </p>
              </div>
            </>
          )}
        </div>
      </div>

      {/* centralizar de novo depois de arrastar o mapa */}
      {!following && position && (
        <button onClick={() => setFollowing(true)}
          className="glass absolute bottom-40 right-3 grid h-12 min-h-[44px] w-12 min-w-[44px] place-items-center rounded-2xl shadow-soft"
          aria-label="Voltar a seguir minha posição">
          <Navigation className="h-5 w-5 text-brand-orange" />
        </button>
      )}

      {/* distância/tempo restantes + destino */}
      <div className="absolute inset-x-3 bottom-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] rounded-3xl bg-white p-4 shadow-lift">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-bold">{destinationLabel}</p>
            <p className="text-sm text-brand-muted">
              {info && !info.arrived
                ? `${km(info.remaining_m)} · ${minutes(info.remaining_s)} restantes`
                : info?.arrived ? 'Destino alcançado' : 'Calculando…'}
            </p>
          </div>
          <span className={cn('shrink-0 rounded-full px-3 py-1.5 text-xs font-bold',
            following ? 'bg-emerald-50 text-emerald-700' : 'bg-brand-bg text-brand-muted')}>
            {following ? 'Seguindo você' : 'Mapa livre'}
          </span>
        </div>
        <div className="mt-3 flex gap-2 text-xs font-semibold text-brand-muted">
          <span className="py-1">Prefere outro app?</span>
          <button onClick={() => openGoogleMaps(destination)} className="min-h-[44px] rounded-full bg-brand-bg px-3">Google Maps</button>
          <button onClick={() => openWaze(destination)} className="min-h-[44px] rounded-full bg-brand-bg px-3">Waze</button>
        </div>
      </div>
    </div>
  );
}
