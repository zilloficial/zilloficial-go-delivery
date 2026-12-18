import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bike, ChevronLeft, MapPin, Maximize2, Minimize2, PackageCheck, X } from 'lucide-react';
import { Avatar, BottomNav, merchantNav } from '@/components/layout';
import { CourierLegend, MapView, type MapMarker } from '@/components/map/MapView';
import { useZones } from '@/hooks/useZones';
import { Alert, Button, Skeleton } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useMerchant, useMerchantDeliveries } from '@/hooks/useMerchant';
import { apiGet } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, km } from '@/lib/format';
import { isBackgroundPresence, normalizeCourierMap, seenAgoLabel, type CourierMapPoint } from '@/lib/courierMap';
import { useSignedUrl } from '@/lib/storage';
import RequestDeliverySheet from './RequestDeliverySheet';

function CourierAvatar({ c }: { c: CourierMapPoint }) {
  const url = useSignedUrl('avatars', c.avatarPath);
  return <Avatar url={url} name={c.name} size={44} />;
}

export default function MerchantCouriers() {
  const { profile } = useAuth();
  const { merchant, address, loading } = useMerchant();
  const { rows: recent } = useMerchantDeliveries(undefined, 20);
  const [couriers, setCouriers] = useState<CourierMapPoint[]>([]);
  const [offline, setOffline] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [picking, setPicking] = useState(false);
  const [preferred, setPreferred] = useState<{ id: string; name: string } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const zones = useZones();
  const mapWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = () => { if (!document.fullscreenElement) setFullscreen(false); };
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggleFullscreen = async () => {
    if (fullscreen) {
      setFullscreen(false);
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      return;
    }
    setFullscreen(true);
    // Tela cheia nativa onde houver; sem suporte (iPhone), o overlay fixo cobre a tela.
    await mapWrapRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  useEffect(() => {
    if (!address) return;
    let alive = true;
    const tick = () => apiGet<unknown>(
      `/merchant/couriers-near?lat=${address.lat}&lng=${address.lng}`)
      .then((r) => {
        if (!alive) return;
        const data = normalizeCourierMap(r);
        setCouriers(data.points); setOffline(data.offlineCount); setErr(null);
      })
      .catch((e) => alive && setErr(errorMessage(e)));
    tick();
    const t = setInterval(tick, 10000);
    return () => { alive = false; clearInterval(t); };
  }, [address]);

  const available = couriers.filter((c) => c.status === 'available');
  const busy = couriers.filter((c) => c.status === 'busy');
  const offlinePoints = couriers.filter((c) => c.status === 'offline');
  const ready = recent.find((d) => ['searching', 'no_courier'].includes(d.status));
  const markers: MapMarker[] = address ? [
    { id: 'store', kind: 'store', position: { lat: address.lat, lng: address.lng } },
    ...couriers.map((c) => ({
      id: c.id,
      kind: c.status === 'offline' ? 'courier-offline' as const
        : c.status === 'busy' ? 'courier-busy' as const : 'courier-available' as const,
      position: { lat: c.lat, lng: c.lng },
      title: c.status === 'offline'
        ? `${c.name} · Offline · última posição conhecida${c.lastSeenAt ? ` · atualizado ${dateTime(c.lastSeenAt)}` : ''}`
        : `${c.name} · ${c.status === 'busy' ? 'Ocupado' : 'Disponível'}${isBackgroundPresence(c) ? ` · online em segundo plano · visto ${seenAgoLabel(c.lastSeenAt)}` : ''}${c.distanceM != null ? ` · a ${km(c.distanceM)} da loja` : ''}`,
    })),
  ] : [];

  const callAll = () => { setPreferred(null); setPicking(false); setSheet(true); };
  const callOne = (c: CourierMapPoint) => { setPreferred({ id: c.id, name: c.name }); setPicking(false); setSheet(true); };

  return (
    <div className="min-h-dvh bg-white">
      <header className="mx-auto flex w-full max-w-xl items-center gap-3 px-5 pb-3 safe-top [--safe-top-pad:1rem] md:max-w-7xl md:px-8">
        <Link to="/lojista" aria-label="Voltar" className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-bg"><ChevronLeft className="h-5 w-5" /></Link>
        <div>
          <h1 className="font-display text-xl font-extrabold leading-tight">Entregadores</h1>
          <p className="text-xs text-brand-muted">{merchant?.trade_name ?? 'Sua loja'} · posições aproximadas, atualiza em tempo real</p>
        </div>
      </header>

      <main className="mx-auto w-full max-w-xl px-5 pb-32 md:max-w-7xl md:px-8 md:pb-8 lg:grid lg:h-[calc(100dvh-6.75rem)] lg:grid-cols-[1.6fr_1fr] lg:items-stretch lg:gap-6">
        {err && <div className="mb-3"><Alert tone="red">{err}</Alert></div>}
        <div ref={mapWrapRef} className={fullscreen
          ? 'fixed inset-0 z-[70] overflow-hidden bg-white [--go-map-attrib-bottom:calc(env(safe-area-inset-bottom,0px)+5.75rem)] md:[--go-map-attrib-bottom:6.75rem]'
          : 'relative overflow-hidden rounded-4xl shadow-soft ring-1 ring-black/5 lg:h-full lg:min-h-[540px]'}>
          {address ? (
            <MapView center={{ lat: address.lat, lng: address.lng }} zoom={14} padding={80} markers={markers} zones={zones}
              className={fullscreen ? 'h-full w-full' : 'h-[52dvh] min-h-[380px] md:h-[58dvh] lg:h-full'} />
          ) : loading ? <Skeleton className="h-[52dvh] min-h-[380px] lg:h-full" /> : (
            <div className="grid h-[52dvh] min-h-[380px] place-items-center bg-brand-bg p-6 text-center lg:h-full">
              <div><p className="font-semibold">Cadastre o endereço do estabelecimento</p>
                <Link to="/lojista/perfil"><Button size="sm" className="mt-3">Configurar endereço</Button></Link></div>
            </div>
          )}
          <div className="glass absolute left-3 top-3 space-y-1 rounded-2xl px-3 py-2 shadow-soft">
            <CourierLegend counts={{ available: available.length, busy: busy.length, offline }} />
            {offline > offlinePoints.length && (
              <p className="pl-9 text-caption text-brand-muted">{offlinePoints.length} com última posição no mapa</p>
            )}
            <p className="flex items-center gap-2 text-xs font-semibold"><span className="grid h-7 w-7 place-items-center rounded-lg bg-go-gradient text-white"><MapPin className="h-4 w-4" /></span> Sua loja</p>
          </div>
          <button type="button" onClick={toggleFullscreen} aria-label={fullscreen ? 'Sair da tela cheia' : 'Ver entregadores em tela cheia'}
            className="glass absolute right-3 top-3 flex items-center gap-2 rounded-2xl px-3 py-2.5 text-xs font-bold shadow-soft">
            {fullscreen ? <Minimize2 className="h-4 w-4 text-brand-orange" /> : <Maximize2 className="h-4 w-4 text-brand-orange" />}
            {fullscreen ? 'Sair' : 'Tela cheia'}
          </button>
          {fullscreen && (
            <div className="absolute inset-x-3 bottom-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] mx-auto flex max-w-2xl items-center gap-3 rounded-3xl bg-brand-black/95 p-3 text-white shadow-lift backdrop-blur md:inset-x-6 md:bottom-6">
              <div className="min-w-0 flex-1 px-2">
                <p className="truncate font-display font-extrabold">{available.length} disponível{available.length === 1 ? '' : 'is'} · {busy.length} ocupado{busy.length === 1 ? '' : 's'} · {offline} offline</p>
                <p className="truncate text-xs text-white/60">{merchant?.trade_name ?? 'Sua loja'} · posições aproximadas, atualiza em tempo real</p>
              </div>
              <Button className="shrink-0" disabled={!address}
                onClick={() => { void toggleFullscreen(); callAll(); }}>
                <Bike className="h-5 w-5" /> Chamar
              </Button>
              <button type="button" onClick={toggleFullscreen} aria-label="Fechar tela cheia"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white/10"><X className="h-5 w-5" /></button>
            </div>
          )}
        </div>

        <section className="-mt-8 relative z-10 mx-3 rounded-4xl bg-white p-5 shadow-lift ring-1 ring-black/5 md:p-6 lg:mx-0 lg:mt-0 lg:max-h-full lg:overflow-y-auto">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-brand-orange/10 text-brand-orange"><PackageCheck className="h-6 w-6" /></span>
              <div>
                <p className="font-display font-extrabold">{ready ? `Pedido ${ready.code} aguardando` : 'Pronto para chamar?'}</p>
                <p className="text-xs text-brand-muted">
                  {ready ? `${ready.recipient_name} · ${ready.dropoff_district}` : 'O frete é calculado pela rota ao confirmar o destino.'}
                </p>
              </div>
            </div>
            {ready && <p className="font-display text-lg font-extrabold">{brl(ready.price_total_cents)}</p>}
          </div>

          <div className="mt-4 flex items-center gap-3">
            <div className="flex -space-x-3">
              {available.slice(0, 4).map((c) => (
                <span key={c.id} className="rounded-full ring-2 ring-white"><CourierAvatar c={c} /></span>
              ))}
              {available.length === 0 && <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-bg text-brand-muted"><Bike className="h-5 w-5" /></span>}
            </div>
            <p className="text-sm font-semibold">
              {available.length === 0 ? 'Nenhum entregador disponível agora'
                : `${available.length} entregador${available.length > 1 ? 'es' : ''} disponíve${available.length > 1 ? 'is' : 'l'} perto da loja`}
            </p>
          </div>

          <Button size="lg" block className="mt-4" disabled={!address} onClick={callAll}>
            <Bike className="h-5 w-5" /> Chamar entregador
          </Button>
          <Button size="lg" block variant="outline" className="mt-2" disabled={!address || available.length === 0}
            onClick={() => setPicking((v) => !v)}>
            Chamar em específico
          </Button>

          {picking && (
            <ul className="mt-3 divide-y divide-black/5">
              {available.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => callOne(c)} className="flex w-full items-center gap-3 py-3 text-left">
                    <CourierAvatar c={c} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{c.name}</span>
                      <span className="flex items-center gap-1 text-xs text-brand-muted"><MapPin className="h-3 w-3" /> a {km(c.distanceM)} da loja{isBackgroundPresence(c) ? ` · visto ${seenAgoLabel(c.lastSeenAt)}` : ''}</span>
                    </span>
                    <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-bold text-emerald-700">{isBackgroundPresence(c) ? 'Online' : 'Disponível'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-center text-xs text-brand-muted">
            Em específico: o escolhido recebe a oferta primeiro; se não aceitar, a busca abre para os demais.
          </p>
        </section>
      </main>

      {merchant && address && (
        <RequestDeliverySheet open={sheet} onClose={() => setSheet(false)} merchant={merchant} address={address}
          phone={profile?.phone ?? null} preferredCourier={preferred} />
      )}
      <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}
