import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { AlertTriangle, ArrowLeft, CheckCircle2, MessageCircle, Navigation, Phone, Undo2 } from 'lucide-react';
import { Mascot } from '@/components/brand';
import { ErrorScreen, FullScreenLoader } from '@/components/layout';
import { MapView, type MapMarker } from '@/components/map/MapView';
import { InAppNavigation } from '@/components/map/InAppNavigation';
import { Alert, Badge, Button, Card, Field, Sheet, Textarea } from '@/components/ui';
import { apiGet, apiPost, subscribeEvents } from '@/lib/api';
import { eventDeliveryId, parsePoints } from '@/lib/delivery';
import { errorMessage } from '@/lib/errors';
import { fetchTodayStats, useCourier, type TodayStats } from '@/hooks/useCourier';
import { useCourierTracking } from '@/hooks/useCourierTracking';
import { brl, CATEGORY_LABEL, km, maskPhone, minutes, SIZE_LABEL } from '@/lib/format';
import { RouteTimeline } from './ui';
import { DeliveryRatingCard } from '@/pages/shared/Ratings';
import { BatchSummary, type BatchInfo } from '@/components/BatchSummary';
import { cn } from '@/lib/cn';
import { whatsappLink, type LatLng } from '@/lib/geo';
import { uploadFile } from '@/lib/storage';
import { CustomerContact } from '@/components/CustomerContact';
import { queuePins, remainingStopPins } from '@/lib/queuePins';

interface Stop {
  seq: number; recipient_name: string; recipient_phone: string | null; address: string; number: string | null;
  district: string | null; reference: string | null; lat: number; lng: number; order_number: string | null;
  status: 'pending' | 'delivered'; delivered_at: string | null;
}
interface D {
  id: string; code: string; status: string; pickup_name: string; pickup_phone: string | null; pickup_address: string; pickup_notes: string | null;
  recipient_name: string; recipient_phone: string; dropoff_address: string; dropoff_number: string; dropoff_complement: string | null;
  dropoff_district: string; dropoff_reference: string | null; package_category: string; package_size: string; package_notes: string | null;
  merchant_order_number: string | null; proof_method: string; distance_m: number; duration_s: number; route_polyline: string | null;
  courier_payout_cents: number; assigned_at: string | null; delivered_at: string | null; cancel_reason: string | null;
  route_deviation_warned_at: string | null; queue_position: number | null;
  leg_started_at: string | null; picked_up_at: string | null;
  cancel_kind: string | null; physically_delivered_at: string | null;
  added_to_delivery_id: string | null;
}

export default function CourierDelivery() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<D | null>(null);
  const [pts, setPts] = useState<{ pickup: LatLng; dropoff: LatLng } | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green' | 'gray'; text: string } | null>(null);
  const [stops, setStops] = useState<Stop[]>([]);
  const [batch, setBatch] = useState<BatchInfo | null>(null);
  const [incidentOpen, setIncidentOpen] = useState(false);
  const [justifyOpen, setJustifyOpen] = useState(false);
  const [stats, setStats] = useState<TodayStats | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  // Mapa segue o motoboy em tempo real; arrastar pausa e o botão retoma.
  const [following, setFollowing] = useState(true);
  const active = !!d && ['courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning'].includes(d.status);
  const { activeDeliveries } = useCourier();
  const tracking = useCourierTracking(active, true);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ delivery: D; points: unknown; stops?: Stop[]; batch?: BatchInfo | null }>(`/deliveries/${id}`);
      setD(data.delivery);
      setStops(data.stops ?? []);
      setBatch(data.batch ?? null);
      setPts(parsePoints(data.points));
    } catch (e) {
      if ((e as { status?: number }).status === 404) setGone(true);
    }
  }, [id]);

  useEffect(() => {
    load();
    return subscribeEvents((event) => {
      if (event.type !== 'delivery.updated') return;
      const eventId = eventDeliveryId(event.data);
      if (!eventId || eventId === id) load();
    });
  }, [id, load]);
  useEffect(() => { if (d && ['delivered', 'returned'].includes(d.status)) fetchTodayStats().then(setStats); }, [d]);

  if (gone) return <ErrorScreen title="Entrega indisponível" text="Esta entrega não está mais vinculada a você." onRetry={() => nav('/entregador')} />;
  if (!d || !pts) return <FullScreenLoader />;

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ tone: 'green', text: ok }); await load(); } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const advance = (to: string) => run(async () => {
    await apiPost(`/deliveries/${d.id}/advance`, { to });
  });
  // Sem código: só tocar em Entreguei (na parada da vez, se for rota).
  const nextStop = stops.find((x) => x.status === 'pending');
  const confirmDelivered = () => run(async () => {
    if (nextStop) await apiPost(`/deliveries/${d.id}/stops/${nextStop.seq}/confirm`);
    else await apiPost(`/deliveries/${d.id}/confirm`);
  }, nextStop && stops.length > 1 ? `Parada ${String(nextStop.seq).padStart(2, '0')} entregue.` : undefined);

  // ---------- SUCESSO
  if (d.status === 'delivered' || d.status === 'returned') {
    const took = d.assigned_at && d.delivered_at ? (new Date(d.delivered_at).getTime() - new Date(d.assigned_at).getTime()) / 1000 : 0;
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center overflow-y-auto bg-brand-black px-6 py-10 text-center text-white">
        <motion.div initial={{ scale: 0.6, rotate: -8 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', damping: 10 }} className="relative">
          <Mascot art="comemoracao" className="h-64" />
          <span className="absolute -right-2 top-6 grid h-14 w-14 place-items-center rounded-full bg-emerald-500 text-white shadow-lift">
            <CheckCircle2 className="h-8 w-8" />
          </span>
        </motion.div>
        <h1 className="mt-4 text-3xl font-extrabold">{d.status === 'delivered' ? 'Entrega concluída!' : 'Devolução concluída!'}</h1>
        <p className="mt-6 font-display text-5xl font-extrabold text-gradient">{brl(d.courier_payout_cents)}</p>
        <p className="text-white/60">{batch && !batch.settled
          ? 'Entra no total do lote — você recebe tudo de uma vez no fim da última entrega'
          : 'Você ganhou nesta entrega'}</p>
        {batch && <div className="mt-6 w-full max-w-sm text-left"><BatchSummary batch={batch} audience="courier" /></div>}
        <div className="mt-8 grid w-full max-w-sm grid-cols-3 gap-3">
          <div className="rounded-2xl bg-white/5 p-3"><p className="text-xs text-white/50">Distância</p><p className="font-bold">{km(d.distance_m)}</p></div>
          <div className="rounded-2xl bg-white/5 p-3"><p className="text-xs text-white/50">Tempo</p><p className="font-bold">{minutes(took)}</p></div>
          <div className="rounded-2xl bg-white/5 p-3"><p className="text-xs text-white/50">Hoje</p><p className="font-bold">{brl(stats?.earnings_cents)}</p></div>
        </div>
        <DeliveryRatingCard deliveryId={d.id} targetLabel="o lojista" dark />
        <Button size="lg" className="mt-6 w-full max-w-sm" onClick={() => nav('/entregador', { replace: true })}>Buscar próxima entrega</Button>
      </div>
    );
  }
  if (d.status === 'cancelled' && (d.cancel_kind === 'deadline' || d.cancel_kind === 'route_deviation')) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-white px-6 py-10 text-center">
        <Mascot art="bracos-cruzados" className="h-48" />
        <h1 className="mt-4 text-2xl font-extrabold">
          {d.cancel_kind === 'deadline' ? 'Passou de 30 minutos' : 'Cancelada por desvio de rota'}
        </h1>
        <p className="mt-3 max-w-sm text-sm text-brand-muted">
          Esta corrida foi cancelada, o valor foi estornado ao lojista e você <strong>não recebe por esta entrega</strong>, mesmo concluindo.
          {d.physically_delivered_at
            ? ' Você já registrou a entrega física. Obrigado por fechar o ciclo.'
            : ' Se o pedido chegou ao cliente, registre a entrega física para o lojista saber.'}
        </p>
        {msg && <div className="mt-4 w-full max-w-sm"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        {!d.physically_delivered_at && (
          <Button size="lg" className="mt-6 w-full max-w-sm" loading={busy}
            onClick={() => run(async () => { await apiPost(`/deliveries/${d.id}/confirm-physical`); }, 'Entrega física registrada. Sem pagamento nesta corrida.')}>
            Entreguei fisicamente (sem pagamento)
          </Button>
        )}
        <Button variant="outline" size="lg" className="mt-3 w-full max-w-sm" onClick={() => setJustifyOpen(true)}>
          Justificar desvio com foto (blitz/acidente)
        </Button>
        <Button variant="outline" size="lg" className="mt-3 w-full max-w-sm" onClick={() => nav('/entregador', { replace: true })}>Voltar</Button>
        <JustifySheet open={justifyOpen} onClose={() => setJustifyOpen(false)} deliveryId={d.id}
          onDone={() => { setJustifyOpen(false); setMsg({ tone: 'green', text: 'Justificativa enviada ao suporte com a foto. Você será avisado da decisão.' }); }} />
      </div>
    );
  }
  if (d.status === 'cancelled' || d.status === 'searching') {
    return <ErrorScreen title="Solicitação cancelada" text={d.cancel_reason ?? 'Esta entrega não está mais com você.'} onRetry={() => nav('/entregador', { replace: true })} />;
  }

  const toPickup = ['courier_assigned', 'arrived_pickup', 'returning'].includes(d.status);
  const stopTarget = !toPickup && nextStop ? { lat: nextStop.lat, lng: nextStop.lng } : null;
  const target = toPickup ? pts.pickup : (stopTarget ?? pts.dropoff);
  // Pinos de tudo que ainda falta: a fila inteira numerada (1ª, 2ª, 3ª),
  // a da vez em destaque. Concluiu uma, o pino dela some e os demais
  // ficam — vale para as entregas da fila e para as paradas desta entrega.
  const queue = queuePins(
    activeDeliveries.some((x) => x.id === d.id)
      ? activeDeliveries.map((x) => x.id === d.id
        ? { ...x, status: d.status, pickup_lat: pts.pickup.lat, pickup_lng: pts.pickup.lng, dropoff_lat: pts.dropoff.lat, dropoff_lng: pts.dropoff.lng }
        : x)
      : [{ id: d.id, status: d.status, pickup_name: d.pickup_name, recipient_name: d.recipient_name,
          pickup_lat: pts.pickup.lat, pickup_lng: pts.pickup.lng, dropoff_lat: pts.dropoff.lat, dropoff_lng: pts.dropoff.lng },
        ...activeDeliveries],
    d.id,
  );
  const stopPins = remainingStopPins(stops);
  const markers: MapMarker[] = [
    // Loja de contexto quando a da vez já foi coletada (o pino numerado
    // dela aponta o cliente); antes da coleta o pino numerado é a loja.
    ...(!toPickup || stops.length ? [{ id: 's', kind: 'store' as const, position: pts.pickup, title: d.pickup_name }] : []),
    ...(stops.length
      ? [
          ...stopPins.map((p): MapMarker => ({
            id: p.id, kind: 'dest', position: p.position, label: p.label, title: p.title,
            emphasis: p.current ? 'current' : 'queued',
          })),
          // As outras entregas da fila continuam no mapa, menores.
          ...queue.filter((p) => p.deliveryId !== d.id).map((p): MapMarker => ({
            id: p.id, kind: p.kind, position: p.position, label: p.label, title: p.title, emphasis: 'queued',
          })),
        ]
      : queue.map((p): MapMarker => ({
          id: p.id, kind: p.kind, position: p.position, label: p.label, title: p.title,
          emphasis: p.current ? 'current' : 'queued',
        }))),
  ];
  if (tracking.position) markers.push({ id: 'me', kind: 'me-busy', position: tracking.position, heading: tracking.heading });
  const stepIdx = { courier_assigned: 1, arrived_pickup: 2, picked_up: 3, arrived_dropoff: 4, returning: 3 }[d.status] ?? 1;

  return (
    <div className="min-h-dvh bg-white">
      <div className="relative [--go-map-attrib-bottom:2rem]">
        <MapView center={target} markers={markers} polyline={d.route_polyline} routePoints={[pts.pickup, ...(stops.length ? stopPins.map((p) => p.position) : [pts.dropoff])]}
          follow={following && active && tracking.position ? { position: tracking.position, include: [target] } : null}
          onUserPan={() => setFollowing(false)}
          className="h-[48dvh] md:h-[56dvh]" padding={60} />
        {active && tracking.position && (
          following ? (
            <button onClick={() => setFollowing(true)} aria-label="Seguindo você"
              className="glass absolute bottom-10 right-4 grid h-12 min-h-[44px] w-12 min-w-[44px] place-items-center rounded-2xl shadow-soft">
              <Navigation className="h-5 w-5 fill-brand-orange text-brand-orange" />
            </button>
          ) : (
            <button onClick={() => setFollowing(true)}
              className="absolute bottom-10 right-4 flex min-h-[44px] items-center gap-2 rounded-2xl bg-brand-black px-4 py-2.5 text-sm font-bold text-white shadow-lift">
              <Navigation className="h-4 w-4 text-brand-orange" /> Seguir você
            </button>
          )
        )}
        <button onClick={() => nav('/entregador')} className="glass absolute left-4 top-4 grid h-11 w-11 place-items-center rounded-2xl shadow-soft" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></button>
        <Badge tone="dark" className="absolute right-4 top-4">{d.code} · etapa {stepIdx}/4</Badge>
      </div>
      <main className="relative -mt-6 mx-auto w-full max-w-xl rounded-t-4xl bg-white px-5 pb-16 pt-6 md:max-w-3xl md:px-8 lg:max-w-4xl">
        {activeDeliveries.length > 1 && (
          <div className="mb-4">
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-brand-muted">
              Suas {activeDeliveries.length} entregas ativas — toque para trocar
            </p>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {activeDeliveries.map((x, i) => (
                <button key={x.id} type="button" onClick={() => nav(`/entregador/entrega/${x.id}`)}
                  aria-current={x.id === d.id ? 'true' : undefined}
                  className={cn('min-h-[44px] shrink-0 rounded-2xl px-3 py-2 text-left text-sm font-semibold',
                    x.id === d.id ? 'bg-brand-black text-white' : 'bg-brand-bg text-brand-black')}>
                  {x.queue_position ?? i + 1}ª · {x.pickup_name ?? x.code ?? 'Entrega'}
                  {x.courier_payout_cents != null ? ` · ${brl(x.courier_payout_cents)}` : ''}
                </button>
              ))}
            </div>
          </div>
        )}
        {batch && <BatchSummary batch={batch} audience="courier" />}
        {d.added_to_delivery_id && ['courier_assigned', 'arrived_pickup'].includes(d.status) && (
          <div className="mb-4 rounded-2xl bg-brand-orangeSoft p-4 text-sm">
            <p><strong>Nova entrega adicionada na sua rota</strong> pela loja
              {d.queue_position ? <> — posição <strong>{d.queue_position}ª</strong> na sua fila</> : null}.
              Colete na loja e siga a ordem; ela tem os 30 minutos dela quando virar a da vez.</p>
            <Button variant="outline" block className="mt-3" loading={busy}
              onClick={() => run(async () => {
                await apiPost(`/deliveries/${d.id}/release`, { reason: 'Entregador recusou a entrega adicionada na rota' });
                nav('/entregador', { replace: true });
              }, 'Entrega adicionada recusada, sem penalidade. Ela voltou para a busca.')}>
              Recusar só esta entrega adicionada (sem penalidade)
            </Button>
          </div>
        )}
        {(tracking.error || tracking.stale) && (
          <div className="mb-3"><Alert tone="orange">
            {tracking.error ?? 'Sua localização parou de atualizar. Reative o GPS do celular e mantenha o app aberto — o lojista acompanha você pelo mapa.'}
          </Alert></div>
        )}

        <ol className="mb-5 flex items-center gap-1.5" aria-label={`Etapa ${stepIdx} de 4`}>
          {['Coleta', 'Retirada', 'Destino', 'Confirmação'].map((label, i) => (
            <li key={label} className="flex-1">
              <span className={cn('block h-1.5 rounded-full', i < stepIdx ? 'bg-go-gradient' : 'bg-black/10')} />
              <span className={cn('mt-1.5 block text-center text-caption font-semibold', i + 1 === stepIdx ? 'text-brand-orange' : 'text-brand-muted')}>{label}</span>
            </li>
          ))}
        </ol>
        <Card className="mb-5">
          <RouteTimeline
            pickupTitle={d.pickup_name} pickupDetail={d.pickup_address}
            dropTitle={d.recipient_name}
            dropDetail={`${d.dropoff_address}, ${d.dropoff_number} · ${d.dropoff_district}`}
          />
          {stops.length > 1 && (
            <ol className="mt-4 space-y-2">
              {stops.map((x) => (
                <li key={x.seq} className={cn('flex items-center gap-3 rounded-2xl p-3 text-sm',
                  x.status === 'delivered' ? 'bg-emerald-50 text-emerald-800' : x.seq === nextStop?.seq ? 'bg-brand-orangeSoft font-semibold' : 'bg-brand-bg text-brand-muted')}>
                  <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-extrabold text-white',
                    x.status === 'delivered' ? 'bg-emerald-500' : 'bg-brand-black')}>{x.status === 'delivered' ? '✓' : String(x.seq).padStart(2, '0')}</span>
                  <span className="min-w-0 flex-1 truncate">{x.recipient_name} · {x.address}{x.number ? `, ${x.number}` : ''}{x.district ? ` - ${x.district}` : ''}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="mt-4 flex flex-wrap gap-2 text-xs font-semibold">
            <span className="rounded-full bg-brand-bg px-3 py-1.5">{km(d.distance_m)}</span>
            <span className="rounded-full bg-brand-bg px-3 py-1.5">{minutes(d.duration_s)}</span>
            <span className="rounded-full bg-brand-orangeSoft px-3 py-1.5 text-brand-orange">Você recebe {brl(d.courier_payout_cents)}</span>
          </div>
        </Card>

        {/* Cliente final visível em toda etapa aceita (telefone só chega
            aqui depois de aceitar; o servidor não expõe na oferta). */}
        <CustomerContact
          className="mb-5"
          name={(!toPickup && nextStop?.recipient_name) || d.recipient_name}
          phone={(!toPickup && nextStop?.recipient_phone) || d.recipient_phone}
          whatsappText="Olá, sou o entregador do GO Delivery com a sua entrega."
        />

        {(d.status === 'courier_assigned' || d.status === 'returning') && (
          <>
            <p className="text-sm font-semibold text-brand-orange">{d.status === 'returning' ? 'Devolver ao estabelecimento' : 'Etapa 1 · Vá até a coleta'}</p>
            <h1 className="mt-1 text-2xl font-bold">{d.pickup_name}</h1>
            <p className="text-sm text-brand-muted">{d.pickup_address}</p>
            <NavButtons onOpen={() => setNavOpen(true)} />
            {d.pickup_phone && <ContactButtons phone={d.pickup_phone} label="Falar com lojista" />}
            {d.status === 'courier_assigned'
              ? <Button size="lg" block className="mt-5" loading={busy} onClick={() => advance('arrived_pickup')}>Cheguei à coleta</Button>
              : (<>
                  <Alert tone="gray">Devolva o pedido na loja. A corrida é cobrada do lojista e você recebe o valor igual.</Alert>
                  <Button size="lg" block className="mt-4" loading={busy}
                    onClick={() => run(async () => { await apiPost(`/deliveries/${d.id}/confirm-return-courier`); })}>
                    Devolvi na loja — confirmar
                  </Button>
                </>)}
          </>
        )}

        {d.status === 'arrived_pickup' && (
          <>
            <p className="text-sm font-semibold text-brand-orange">Etapa 2 · Retirada</p>
            <h1 className="mt-1 text-2xl font-bold">Confira o pedido</h1>
            <Card className="mt-4 space-y-2 text-sm">
              <Row k="Encomenda" v={`${CATEGORY_LABEL[d.package_category]} · ${SIZE_LABEL[d.package_size]}`} />
              {d.merchant_order_number && <Row k="Nº do pedido" v={d.merchant_order_number} />}
              <Row k="Destinatário" v={d.recipient_name} />
              {d.pickup_notes && <Row k="Retirada" v={d.pickup_notes} />}
              {d.package_notes && <Row k="Observações" v={d.package_notes} />}
            </Card>
            <div className="mt-4"><Alert tone="orange">
              <strong>Rota obrigatória e prazo de 30 minutos:</strong> ao confirmar, siga direto para o cliente pela rota de {km(d.distance_m)} que foi cobrada do lojista.
              Você tem <strong>30 minutos</strong> para entregar esta (se tiver outras na fila, cada uma tem seus 30 minutos, na ordem).
              Desviar do caminho ou passar do prazo cancela esta corrida, estorna o lojista e você não recebe nada por ela, mesmo concluindo depois.
            </Alert></div>
            <Button size="lg" block className="mt-5" loading={busy} onClick={() => advance('picked_up')}>Confirmar retirada e seguir direto</Button>
          </>
        )}

        {d.status === 'picked_up' && (
          <>
            <p className="text-sm font-semibold text-brand-orange">Etapa 3 · {nextStop && stops.length > 1 ? `Parada ${String(nextStop.seq).padStart(2, '0')} de ${String(stops.length).padStart(2, '0')}` : 'Vá até o destino'}</p>
            <h1 className="mt-1 text-2xl font-bold">{nextStop?.recipient_name ?? d.recipient_name}</h1>
            <p className="text-sm text-brand-muted">{nextStop ? `${nextStop.address}${nextStop.number ? `, ${nextStop.number}` : ''}${nextStop.district ? ` · ${nextStop.district}` : ''}` : `${d.dropoff_address}, ${d.dropoff_number} · ${d.dropoff_district}`}</p>
            {(nextStop?.reference ?? d.dropoff_reference) && <p className="mt-1 text-sm">Referência: {nextStop?.reference ?? d.dropoff_reference}</p>}
            {d.route_deviation_warned_at
              ? <div className="mt-3"><Alert tone="red"><strong>Você saiu da rota da entrega.</strong> Volte para a rota e siga direto ao cliente — se continuar fora, a corrida será cancelada, o lojista estornado e você não recebe por ela.</Alert></div>
              : <div className="mt-3"><Alert tone="orange">Siga direto ao cliente pela rota de {km(d.distance_m)}.
                  {d.leg_started_at && <> Prazo desta entrega: até <strong>{new Date(new Date(d.leg_started_at).getTime() + 30 * 60000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</strong> (30 min).</>}
                  {' '}Desviar ou passar do prazo cancela a corrida e você não recebe por ela.</Alert></div>}
            <NavButtons onOpen={() => setNavOpen(true)} />
            <Button size="lg" block className="mt-5" loading={busy} onClick={confirmDelivered}>
              {nextStop && stops.length > 1 ? `Entreguei a parada ${String(nextStop.seq).padStart(2, '0')}` : 'Entreguei'}
            </Button>
          </>
        )}

        {d.status === 'arrived_dropoff' && (
          <>
            <p className="text-sm font-semibold text-brand-orange">Etapa 4 · Confirme a entrega</p>
            <h1 className="mt-1 text-2xl font-bold">{nextStop?.recipient_name ?? d.recipient_name}</h1>
            <Button size="lg" block className="mt-5" loading={busy} onClick={confirmDelivered}>
              {nextStop && stops.length > 1 ? `Entreguei a parada ${String(nextStop.seq).padStart(2, '0')}` : 'Entreguei'}
            </Button>
          </>
        )}

        {['picked_up', 'arrived_dropoff'].includes(d.status) && (
          <div className="mt-4 rounded-2xl bg-brand-bg p-4 text-sm">
            <p><strong>Precisou desviar da rota</strong> (blitz, acidente, rua fechada)? Tire uma foto de onde você está e justifique para o suporte liberar o valor da sua entrega.</p>
            <Button variant="outline" block className="mt-3" onClick={() => setJustifyOpen(true)}>
              Justificar desvio com foto
            </Button>
          </div>
        )}
        {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        <div className="mt-6 flex items-center justify-between rounded-2xl bg-brand-bg p-4 text-sm">
          <span className="text-brand-muted">Você recebe</span><span className="font-display text-lg font-bold">{brl(d.courier_payout_cents)}</span>
        </div>
        {d.status !== 'returning' && (
          <Button variant="dangerGhost" block className="mt-3" onClick={() => setIncidentOpen(true)}><AlertTriangle className="h-4 w-4" />Registrar ocorrência</Button>
        )}
      </main>
      {navOpen && (
        <InAppNavigation
          destination={target}
          destinationLabel={toPickup ? d.pickup_name : (nextStop?.recipient_name ?? d.recipient_name)}
          destinationKind={toPickup ? 'store' : 'dest'}
          position={tracking.position}
          heading={tracking.heading}
          onClose={() => setNavOpen(false)}
        />
      )}
      <JustifySheet open={justifyOpen} onClose={() => setJustifyOpen(false)} deliveryId={d.id}
        onDone={() => { setJustifyOpen(false); setMsg({ tone: 'green', text: 'Justificativa enviada ao suporte com a foto. Você será avisado da decisão.' }); }} />
      <IncidentSheet open={incidentOpen} onClose={() => setIncidentOpen(false)} status={d.status}
        onSubmit={(type, notes) => run(async () => {
          if (type === 'release') await apiPost(`/deliveries/${d.id}/release`, { reason: notes || 'Desistência do entregador' });
          else await apiPost('/occurrences', { delivery_id: d.id, reason: type, description: notes || undefined });
          setIncidentOpen(false);
          if (type === 'release' || (type === 'vehicle_problem' && ['courier_assigned', 'arrived_pickup'].includes(d.status))) nav('/entregador', { replace: true });
        }, 'Ocorrência enviada direto ao lojista.') } busy={busy} />
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4"><span className="text-brand-muted">{k}</span><span className="text-right font-medium">{v}</span></div>;
}
function NavButtons({ onOpen }: { onOpen: () => void }) {
  // Rota dentro do próprio app é o padrão; Maps/Waze ficam como opção
  // secundária dentro da tela de navegação.
  return (
    <Button block className="mt-4" onClick={onOpen}>
      <Navigation className="h-4 w-4" />Ver rota no app
    </Button>
  );
}
function ContactButtons({ phone, label }: { phone: string; label: string }) {
  return (
    <div className="mt-3 grid grid-cols-2 gap-3">
      <a href={`tel:${phone}`}><Button variant="outline" block><Phone className="h-4 w-4" />{label.startsWith('Falar') ? 'Ligar' : 'Ligar'}</Button></a>
      <a href={whatsappLink(phone)} target="_blank" rel="noopener noreferrer"><Button variant="outline" block><MessageCircle className="h-4 w-4" />WhatsApp</Button></a>
      <p className="col-span-2 -mt-1 text-center text-xs text-brand-muted">{label} · {maskPhone(phone)}</p>
    </div>
  );
}

function IncidentSheet({ open, onClose, status, onSubmit, busy }: { open: boolean; onClose: () => void; status: string; onSubmit: (t: string, n: string) => void; busy: boolean }) {
  const beforePickup = ['courier_assigned', 'arrived_pickup'].includes(status);
  const options = beforePickup
    ? [{ v: 'release', l: 'Não consigo fazer esta entrega', icon: <Undo2 className="h-4 w-4" /> }, { v: 'vehicle_problem', l: 'Problema com a moto' }, { v: 'location_failure', l: 'Falha de GPS / localização' }, { v: 'other', l: 'Outra ocorrência' }]
    : [{ v: 'recipient_absent', l: 'Cliente não atendeu (devolver à loja)' }, { v: 'wrong_address', l: 'Endereço errado (devolver à loja)' }, { v: 'recipient_refused', l: 'Cliente recusou (devolver à loja)' }, { v: 'product_problem', l: 'Produto com problema (devolver à loja)' }, { v: 'vehicle_problem', l: 'Problema com a moto' }, { v: 'location_failure', l: 'Falha de GPS / localização' }, { v: 'other', l: 'Outra ocorrência' }];
  const [type, setType] = useState(options[0].v);
  const [notes, setNotes] = useState('');
  useEffect(() => { setType(options[0].v); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet open={open} onClose={onClose} title="Registrar ocorrência">
      <div className="space-y-2">
        {options.map((o) => (
          <label key={o.v} className="flex items-center gap-3 rounded-2xl border border-black/10 p-3.5 text-sm">
            <input type="radio" checked={type === o.v} onChange={() => setType(o.v)} className="h-5 w-5 accent-brand-orange" />{o.l}
          </label>
        ))}
        <Field label="Detalhes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} /></Field>
        {beforePickup && <p className="text-xs text-brand-muted">Antes da coleta, a entrega volta automaticamente para a busca, sem nova cobrança ao lojista.</p>}
        <Button block size="lg" loading={busy} onClick={() => onSubmit(type, notes.trim())}><CheckCircle2 className="h-4 w-4" />Enviar</Button>
      </div>
    </Sheet>
  );
}

function JustifySheet({ open, onClose, deliveryId, onDone }: {
  open: boolean; onClose: () => void; deliveryId: string; onDone: () => void;
}) {
  const [reason, setReason] = useState('blitz');
  const [statement, setStatement] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    if (!photo) { setErr('A foto do local é obrigatória para comprovar o desvio.'); return; }
    if (statement.trim().length < 10) { setErr('Conte o que aconteceu (pelo menos uma frase).'); return; }
    setBusy(true); setErr(null);
    try {
      // compressImage redesenha no canvas: metadados da foto não sobem.
      const path = await uploadFile('delivery-proofs', `${deliveryId}/justificativa.jpg`, photo);
      await apiPost(`/deliveries/${deliveryId}/route-justification`,
        { reason, statement: statement.trim(), photo_path: path });
      onDone();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <Sheet open={open} onClose={onClose} title="Justificar desvio de rota">
      <div className="space-y-3">
        <p className="text-sm text-brand-muted">
          Blitz, acidente ou rua fechada? Envie a foto de onde você está e o seu depoimento.
          Confirmando, o suporte libera o valor da entrega para você.
        </p>
        <div className="space-y-2">
          {[['blitz', 'Blitz / fiscalização'], ['acidente', 'Acidente na via'],
            ['rua_fechada', 'Rua fechada / obra'], ['outro', 'Outro motivo']].map(([v, l]) => (
            <label key={v} className="flex items-center gap-3 rounded-2xl border border-black/10 p-3.5 text-sm">
              <input type="radio" checked={reason === v} onChange={() => setReason(v)} className="h-5 w-5 accent-brand-orange" />{l}
            </label>
          ))}
        </div>
        <Field label="Seu depoimento">
          <Textarea value={statement} onChange={(e) => setStatement(e.target.value)} maxLength={1000}
            placeholder="Ex.: blitz na Av. Porto Alegre, precisei contornar pelo bairro…" />
        </Field>
        <Field label="Foto do local (obrigatória)">
          <input type="file" accept="image/*" capture="environment"
            onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
            className="w-full rounded-2xl border border-black/10 p-3 text-sm" />
        </Field>
        {photo && <p className="text-xs text-brand-muted">Foto selecionada: {photo.name}</p>}
        {err && <Alert tone="red">{err}</Alert>}
        <Button block size="lg" loading={busy} onClick={submit}>Enviar justificativa ao suporte</Button>
      </div>
    </Sheet>
  );
}
