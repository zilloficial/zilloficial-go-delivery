import { MerchantDocuments } from './MerchantDocuments';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Bike, CheckCircle2, CircleDollarSign, Clock, Package, TriangleAlert, Users, Wallet } from 'lucide-react';
import { Logo } from '@/components/brand';
import { Avatar, BottomNav, merchantNav, NotificationBell } from '@/components/layout';
import { CourierLegend, MapView, type MapMarker } from '@/components/map/MapView';
import { homeAvailableCount, isBackgroundPresence, normalizeCourierMap, seenAgoLabel, type CourierMapPoint } from '@/lib/courierMap';
import { Alert, Button, Skeleton, Stat } from '@/components/ui';
import { DeliveryItem } from '@/components/DeliveryItem';
import { EmptyState } from '@/components/brand';
import { useAuth } from '@/context/AuthProvider';
import { startOfToday, useMerchant, useMerchantDeliveries } from '@/hooks/useMerchant';
import { apiGet } from '@/lib/api';
import { publicUrl } from '@/lib/storage';
import { ACTIVE_STATUSES, brl, dateTime, km } from '@/lib/format';
import { balanceWarning, MERCHANT_NEGATIVE_FLOOR_CENTS, type RechargeOptions } from '@/lib/monetization';
import RequestDeliverySheet from './RequestDeliverySheet';
import { MerchantPushRequiredCard, StoreLocationRequiredCard, useMerchantPushGate } from '@/components/ActivationCards';
import { merchantPushBlocksCall, storeLocationOk } from '@/lib/activations';

interface WalletOptions extends RechargeOptions {
  balance_cents: number;
  reserved_cents: number;
  available_cents?: number;
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

export default function MerchantHome() {
  const { profile } = useAuth();
  const { merchant, address, loading, reload } = useMerchant();
  const needsDocs = !merchant?.is_test_account && !!merchant?.document_status && !['legacy','approved'].includes(merchant.document_status);
  const { rows: today } = useMerchantDeliveries(startOfToday(), 200);
  const { rows: recent } = useMerchantDeliveries(undefined, 6);
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get('nova') === '1');
  const [available, setAvailable] = useState<number | null>(null);
  const [couriers, setCouriers] = useState<CourierMapPoint[]>([]);
  const [wallet, setWallet] = useState<WalletOptions | null>(null);
  // Ativações obrigatórias: push neste aparelho + pino da loja confirmado.
  // Travam só o chamar motoboy — carteira/recarga e entregas seguem livres.
  const pushGate = useMerchantPushGate();
  const pushBlocked = pushGate.gate !== null && merchantPushBlocksCall(pushGate.gate);
  const storeOk = storeLocationOk(address);

  // Saldo/aviso de recarga: campos do servidor (options). Sem resposta, não
  // inventa aviso nem bloqueio — o sheet valida de novo ao confirmar.
  useEffect(() => {
    if (open) return; // recarrega ao fechar o sheet (saldo pode ter mudado)
    let alive = true;
    apiGet<WalletOptions>('/merchant/recharge/options')
      .then((r) => { if (alive) setWallet(r); })
      .catch(() => { if (alive) setWallet(null); });
    return () => { alive = false; };
  }, [open]);

  const walletAvailable = wallet
    ? wallet.available_cents ?? wallet.balance_cents - wallet.reserved_cents
    : null;
  const warn = balanceWarning({
    availableCents: walletAvailable, baseFareCents: wallet?.base_fare_cents,
    estimatedRidesLeft: wallet?.estimated_rides_left,
    lowBalanceWarning: wallet?.low_balance_warning, canCallCouriers: wallet?.can_call_couriers,
  });
  const balanceBlocked = warn.level === 'blocked';
  const callBlocked = !storeOk || needsDocs || balanceBlocked || pushBlocked;

  useEffect(() => { if (params.get('nova') === '1') { if (!callBlocked) setOpen(true); setParams({}, { replace: true }); } }, [params, setParams, callBlocked]);

  // Entregadores no mapa da home: mesma fonte da tela Entregadores
  // (posição aproximada, moto por status, offline na última conhecida).
  // O selo conta a partir dos mesmos pontos desenhados, então contagem e
  // marcadores sempre concordam.
  useEffect(() => {
    if (!address) return;
    let alive = true;
    const tick = () => apiGet<unknown>(`/merchant/couriers-near?lat=${address.lat}&lng=${address.lng}`)
      .then((r) => {
        if (!alive) return;
        const data = normalizeCourierMap(r);
        setCouriers(data.points);
        setAvailable(homeAvailableCount(data.points));
      })
      .catch(() => { if (alive) { setCouriers([]); setAvailable(null); } });
    tick();
    const t = setInterval(tick, 20000);
    return () => { alive = false; clearInterval(t); };
  }, [address]);

  const mapMarkers: MapMarker[] = address ? [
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
  const legendCounts = {
    available: couriers.filter((c) => c.status === 'available').length,
    busy: couriers.filter((c) => c.status === 'busy').length,
    offline: couriers.filter((c) => c.status === 'offline').length,
  };

  const stats = useMemo(() => {
    const paidStates = ['searching', 'no_courier', 'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning', 'returned', 'delivered'];
    return {
      total: today.filter((d) => d.status !== 'cancelled' && d.status !== 'payment_failed').length,
      active: today.filter((d) => ACTIVE_STATUSES.includes(d.status)).length,
      done: today.filter((d) => d.status === 'delivered').length,
      spent: today.filter((d) => paidStates.includes(d.status)).reduce((s, d) => s + d.price_total_cents, 0),
    };
  }, [today]);
  const active = today.filter((d) => ACTIVE_STATUSES.includes(d.status));

  return (
    <div className="min-h-dvh bg-white">
      <header className="mx-auto flex max-w-xl items-center justify-between px-5 pb-3 safe-top [--safe-top-pad:1rem] md:max-w-7xl md:px-8">
        <div className="flex items-center gap-3">
          <Avatar url={publicUrl('merchant-logos', merchant?.logo_path)} name={merchant?.trade_name ?? profile?.full_name} />
          <div>
            <p className="text-xs text-brand-muted">{greeting()}, {(profile?.full_name ?? '').split(' ')[0]}</p>
            <p className="font-display text-lg font-bold leading-tight">{merchant?.trade_name ?? '…'}</p>
          </div>
        </div>
        <div className="flex items-center gap-2"><Logo withName={false} size={28} /><NotificationBell to="/lojista/notificacoes" /></div>
      </header>

      <main className="mx-auto w-full max-w-xl px-5 pb-32 md:max-w-7xl md:px-8 md:pb-10">
        {merchant && needsDocs && <MerchantDocuments shop={merchant} hasAddress={!!address} reload={reload} />}
        <div className="relative overflow-hidden rounded-4xl">
          {address ? (
            <MapView center={{ lat: address.lat, lng: address.lng }} zoom={15} padding={70} className="h-[38dvh] min-h-[300px] md:h-[48dvh] lg:h-[54dvh]"
              markers={mapMarkers} />
          ) : loading ? <Skeleton className="h-[38dvh] min-h-[300px] md:h-[48dvh] lg:h-[54dvh]" /> : (
            <div className="grid h-[38dvh] min-h-[300px] place-items-center bg-brand-bg p-6 text-center">
              <div><p className="font-semibold">Cadastre o endereço do estabelecimento</p>
                <Link to="/lojista/perfil"><Button size="sm" className="mt-3">Configurar endereço</Button></Link></div>
            </div>
          )}
          <Link to="/lojista/entregadores" className="glass absolute left-3 top-3 flex items-center gap-2 rounded-2xl px-3 py-2 text-sm font-semibold shadow-soft">
            <span className={`h-2.5 w-2.5 rounded-full ${available ? 'bg-emerald-500' : 'bg-brand-muted'}`} />
            <Users className="h-4 w-4" />
            {available === null ? 'Verificando…' : available === 0 ? 'Nenhum entregador online agora' : `${available} entregador${available > 1 ? 'es' : ''} na região`}
          </Link>
          {couriers.length > 0 && (
            <div className="glass absolute bottom-12 left-3 rounded-2xl px-3 py-2 shadow-soft">
              <CourierLegend counts={legendCounts} />
            </div>
          )}
        </div>

        <motion.div whileTap={{ scale: 0.98 }} className="-mt-8 relative z-10 px-3 md:mx-auto md:max-w-xl md:px-0">
          <Button size="lg" block className="h-16 rounded-3xl text-lg"
                        disabled={callBlocked} onClick={() => setOpen(true)}>
            <Bike className="h-6 w-6" /> Chamar motoboy
          </Button>
        </motion.div>

        {pushGate.gate && pushBlocked && (
          <MerchantPushRequiredCard gate={pushGate.gate} busy={pushGate.busy} onActivate={() => void pushGate.activate()} />
        )}
        {!loading && !storeOk && <StoreLocationRequiredCard hasAddress={!!address} />}
        {balanceBlocked && (
          <div className="mt-4 md:mx-auto md:max-w-xl">
            <Alert tone="red" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
              <b>{walletAvailable != null && walletAvailable < 0 ? 'Seu saldo está negativo.' : 'Saldo insuficiente para chamar entregadores.'}</b>{' '}
              {walletAvailable != null && <>Você tem {brl(walletAvailable)} disponível. </>}
              Recarregue sua carteira para voltar a chamar motoboy.
              {walletAvailable != null && walletAvailable < 0 && <> A recarga desconta o negativo automaticamente.{walletAvailable <= MERCHANT_NEGATIVE_FLOOR_CENTS ? ' Seu saldo está no limite de -R$ 8,00.' : ''}</>}
              <Link to="/lojista/financeiro#recarregar" className="mt-3 block">
                <Button block size="lg"><Wallet className="h-5 w-5" /> Recarregar carteira</Button>
              </Link>
            </Alert>
          </div>
        )}
        {warn.level === 'low' && (
          <div className="mt-4 md:mx-auto md:max-w-xl">
            <Alert tone="orange" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
              <b>Seu saldo está acabando.</b>{' '}
              {warn.ridesLeft != null
                ? <>Faltam ~{warn.ridesLeft} {warn.ridesLeft === 1 ? 'entrega estimada' : 'entregas estimadas'} na tarifa mínima
                    {walletAvailable != null && <> ({brl(walletAvailable)} disponível)</>}. </>
                : null}
              <Link to="/lojista/financeiro#recarregar" className="font-bold text-brand-orange">
                Recarregar agora
              </Link>{' '}para não parar de chamar entregadores.
            </Alert>
          </div>
        )}

        {active.length > 0 && (
          <section className="mt-6">
            <h2 className="mb-2 text-lg font-bold">Em andamento</h2>
            <div className="card divide-y divide-black/5 p-2 md:grid md:grid-cols-2 md:gap-3 md:divide-y-0 md:bg-transparent md:p-0 md:shadow-none md:ring-0 xl:grid-cols-3">
              {active.map((d) => (
                <DeliveryItem key={d.id} to={`/lojista/entregas/${d.id}`} code={d.code} status={d.status} title={d.recipient_name}
                  subtitle={d.dropoff_district} amount={d.price_total_cents} at={d.created_at} />
              ))}
            </div>
          </section>
        )}

        <section className="mt-6 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
          <Stat label="Entregas hoje" value={stats.total} icon={<Package className="h-3.5 w-3.5" />} />
          <Stat label="Em andamento" value={stats.active} icon={<Clock className="h-3.5 w-3.5" />} />
          <Stat label="Concluídas" value={stats.done} icon={<CheckCircle2 className="h-3.5 w-3.5" />} />
          <Stat label="Gasto hoje" value={brl(stats.spent)} icon={<CircleDollarSign className="h-3.5 w-3.5" />} />
        </section>

        <section className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-lg font-bold">Últimas entregas</h2>
            <Link to="/lojista/entregas" className="text-sm font-semibold text-brand-orange">Ver todas</Link>
          </div>
          {recent.length === 0 ? (
            <div className="card"><EmptyState title="Nenhuma entrega ainda" text="Quando você chamar um motoboy, as entregas aparecem aqui." /></div>
          ) : (
            <div className="card divide-y divide-black/5 p-2 md:grid md:grid-cols-2 md:gap-3 md:divide-y-0 md:bg-transparent md:p-0 md:shadow-none md:ring-0 xl:grid-cols-3">
              {recent.map((d) => (
                <DeliveryItem key={d.id} to={`/lojista/entregas/${d.id}`} code={d.code} status={d.status} title={d.recipient_name}
                  subtitle={d.dropoff_district} amount={d.price_total_cents} at={d.created_at} />
              ))}
            </div>
          )}
        </section>
        {!address && !loading && <div className="mt-4"><Alert>Sem endereço de coleta não é possível solicitar entregas.</Alert></div>}
      </main>

      {!callBlocked && merchant && address && <RequestDeliverySheet open={open} onClose={() => setOpen(false)} merchant={merchant} address={address} phone={profile?.phone ?? null} />}
      <BottomNav items={merchantNav} action={needsDocs ? undefined
        : balanceBlocked
          ? { to: '/lojista/financeiro#recarregar', label: 'Recarregar carteira' }
          : !storeOk
            ? { to: '/lojista/perfil', label: 'Confirmar localização' }
            : pushBlocked
              ? undefined
              : { to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}
