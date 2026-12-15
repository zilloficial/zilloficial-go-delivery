import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bike, ChevronLeft, MapPin, PackageCheck } from 'lucide-react';
import { Avatar, BottomNav, merchantNav } from '@/components/layout';
import { MapView, type MapMarker } from '@/components/map/MapView';
import { Alert, Button, Skeleton } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useMerchant, useMerchantDeliveries } from '@/hooks/useMerchant';
import { apiGet } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, km } from '@/lib/format';
import { useSignedUrl } from '@/lib/storage';
import RequestDeliverySheet from './RequestDeliverySheet';

interface NearCourier {
  id: string; first_name: string; avatar_path: string | null;
  lat: number; lng: number; distance_m: number; busy: boolean;
}

function CourierAvatar({ c }: { c: NearCourier }) {
  const url = useSignedUrl('avatars', c.avatar_path);
  return <Avatar url={url} name={c.first_name} size={44} />;
}

export default function MerchantCouriers() {
  const { profile } = useAuth();
  const { merchant, address, loading } = useMerchant();
  const { rows: recent } = useMerchantDeliveries(undefined, 20);
  const [couriers, setCouriers] = useState<NearCourier[]>([]);
  const [offline, setOffline] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [picking, setPicking] = useState(false);
  const [preferred, setPreferred] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!address) return;
    let alive = true;
    const tick = () => apiGet<{ couriers: NearCourier[]; offline_count: number }>(
      `/merchant/couriers-near?lat=${address.lat}&lng=${address.lng}`)
      .then((r) => { if (alive) { setCouriers(r.couriers); setOffline(r.offline_count); setErr(null); } })
      .catch((e) => alive && setErr(errorMessage(e)));
    tick();
    const t = setInterval(tick, 20000);
    return () => { alive = false; clearInterval(t); };
  }, [address]);

  const available = couriers.filter((c) => !c.busy);
  const busy = couriers.filter((c) => c.busy);
  const ready = recent.find((d) => ['searching', 'no_courier'].includes(d.status));
  const markers: MapMarker[] = address ? [
    { id: 'store', kind: 'store', position: { lat: address.lat, lng: address.lng } },
    ...couriers.map((c) => ({
      id: c.id, kind: c.busy ? 'courier-busy' as const : 'courier-available' as const,
      position: { lat: c.lat, lng: c.lng },
    })),
  ] : [];

  const callAll = () => { setPreferred(null); setPicking(false); setSheet(true); };
  const callOne = (c: NearCourier) => { setPreferred({ id: c.id, name: c.first_name }); setPicking(false); setSheet(true); };

  return (
    <div className="min-h-dvh bg-white">
      <header className="mx-auto flex max-w-xl items-center gap-3 px-5 pb-3 pt-4 safe-top md:max-w-6xl md:px-8">
        <Link to="/lojista" aria-label="Voltar" className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-bg"><ChevronLeft className="h-5 w-5" /></Link>
        <div>
          <h1 className="font-display text-xl font-extrabold leading-tight">Entregadores</h1>
          <p className="text-xs text-brand-muted">{merchant?.trade_name ?? 'Sua loja'} · posições aproximadas, atualiza a cada 20s</p>
        </div>
      </header>

      <main className="mx-auto max-w-xl px-5 pb-32 md:max-w-6xl md:px-8 md:pb-16 lg:grid lg:grid-cols-[1.5fr_1fr] lg:items-start lg:gap-6">
        {err && <div className="mb-3"><Alert tone="red">{err}</Alert></div>}
        <div className="relative overflow-hidden rounded-[2rem]">
          {address ? (
            <MapView center={{ lat: address.lat, lng: address.lng }} zoom={14} markers={markers} className="h-[380px] lg:h-[560px]" />
          ) : loading ? <Skeleton className="h-[380px] lg:h-[560px]" /> : (
            <div className="grid h-[380px] place-items-center bg-brand-bg p-6 text-center">
              <div><p className="font-semibold">Cadastre o endereço do estabelecimento</p>
                <Link to="/lojista/perfil"><Button size="sm" className="mt-3">Configurar endereço</Button></Link></div>
            </div>
          )}
          <div className="glass absolute left-3 top-3 space-y-1 rounded-2xl px-3 py-2 text-xs font-semibold shadow-soft">
            <p className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Disponível · {available.length}</p>
            <p className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> Ocupado · {busy.length}</p>
            <p className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Offline · {offline}</p>
            <p className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-brand-orange" /> Sua loja</p>
          </div>
        </div>

        <section className="-mt-8 relative z-10 mx-3 rounded-[2rem] bg-white p-5 shadow-lift ring-1 ring-black/5 lg:mx-0 lg:mt-0">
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

          <Button size="lg" block className="mt-4 h-14 rounded-3xl text-base" disabled={!address} onClick={callAll}>
            <Bike className="h-5 w-5" /> Chamar entregador
          </Button>
          <Button size="lg" block variant="outline" className="mt-2 h-14 rounded-3xl text-base" disabled={!address || available.length === 0}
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
                      <span className="block truncate font-semibold">{c.first_name}</span>
                      <span className="flex items-center gap-1 text-xs text-brand-muted"><MapPin className="h-3 w-3" /> a {km(c.distance_m)} da loja</span>
                    </span>
                    <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-bold text-emerald-600">Disponível</span>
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
