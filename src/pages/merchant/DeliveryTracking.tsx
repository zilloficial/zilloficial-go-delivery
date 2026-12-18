import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, Check, Copy, ExternalLink, MessageCircle, Navigation, Phone, RefreshCw, X } from 'lucide-react';
import { Mascot } from '@/components/brand';
import { Avatar, ErrorScreen, FullScreenLoader } from '@/components/layout';
import { MapView, type MapMarker } from '@/components/map/MapView';
import { Alert, Badge, Button, Card, Field, Sheet, Textarea } from '@/components/ui';
import { apiGet, apiPost, subscribeEvents } from '@/lib/api';
import { eventDeliveryId, eventLatLng, parsePoints } from '@/lib/delivery';
import { errorMessage } from '@/lib/errors';
import { useSignedUrl } from '@/lib/storage';
import { brl, CATEGORY_LABEL, dateTime, km, minutes, STATUS_LABEL, time } from '@/lib/format';
import { haversine, whatsappLink, type LatLng } from '@/lib/geo';
import { DeliveryRatingCard } from '@/pages/shared/Ratings';
import AddToRouteSheet from './AddToRouteSheet';
import { CustomerContact } from '@/components/CustomerContact';
import { BatchSummary, type BatchInfo } from '@/components/BatchSummary';
import { remainingStopPins } from '@/lib/queuePins';

interface Delivery {
  id: string; code: string; status: string; courier_id: string | null; created_at: string; pickup_name: string; pickup_address: string;
  recipient_name: string; recipient_phone: string; dropoff_address: string; dropoff_number: string; dropoff_district: string;
  package_category: string; distance_m: number; duration_s: number; route_polyline: string | null; price_total_cents: number;
  payment_method: string; search_started_at: string | null; proof_method: string; cancel_reason: string | null; merchant_order_number: string | null;
  added_to_delivery_id?: string | null; queue_position?: number | null;
}
interface Payment { id: string; status: string; method: string; pix_qr_code_base64: string | null; pix_copy_paste: string | null; invoice_url: string | null; receipt_url: string | null }
interface HistoryRow { id: number; event: string; created_at: string; reason: string | null }
interface CourierInfo { full_name: string; phone: string | null; avatar_path: string | null; vehicle: string | null; plate: string | null; color: string | null; lat: number | null; lng: number | null; location_at: string | null }

const TIMELINE: { event: string; label: string }[] = [
  { event: 'created', label: 'Solicitação criada' },
  { event: 'searching', label: 'Procurando entregador' },
  { event: 'courier_assigned', label: 'Entregador encontrado' },
  { event: 'to_pickup', label: 'A caminho da coleta' },
  { event: 'arrived_pickup', label: 'Chegou ao estabelecimento' },
  { event: 'picked_up', label: 'Pedido coletado' },
  { event: 'to_dropoff', label: 'A caminho do destino' },
  { event: 'arrived_dropoff', label: 'Chegou ao destino' },
  { event: 'delivered', label: 'Entrega concluída' },
];

function Radar({ startedAt }: { startedAt: string | null }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setElapsed(startedAt ? Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000)) : 0), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  return (
    <div className="relative mx-auto grid h-56 w-56 place-items-center">
      {[0, 0.8, 1.6].map((d) => (
        <span key={d} className="absolute h-24 w-24 rounded-full border-2 border-brand-orange/60 animate-radar" style={{ animationDelay: `${d}s` }} />
      ))}
      <Mascot art="rastreamento" className="relative h-40" />
      <span className="absolute -bottom-2 rounded-full bg-brand-black px-3 py-1 font-mono text-sm text-white">
        {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(elapsed % 60).padStart(2, '0')}
      </span>
    </div>
  );
}

export default function DeliveryTracking() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Delivery | null>(null);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [courier, setCourier] = useState<CourierInfo | null>(null);
  const [courierPos, setCourierPos] = useState<LatLng | null>(null);
  const [points, setPoints] = useState<{ pickup: LatLng; dropoff: LatLng } | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [addRouteOpen, setAddRouteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Mapa segue o entregador em tempo real; arrastar pausa e o botão retoma.
  const [following, setFollowing] = useState(true);
  const lastLocationLoad = useRef(0);

  const [proofPath, setProofPath] = useState<string | null>(null);
  const [batch, setBatch] = useState<BatchInfo | null>(null);
  const [stops, setStops] = useState<{ seq: number; recipient_name: string; address: string; number: string | null; district: string | null; status: string; lat: number; lng: number }[]>([]);
  const load = useCallback(async () => {
    try {
      const data = await apiGet<{
        delivery: Delivery; points: unknown; payment: Payment | null;
        history: HistoryRow[]; courier_info: CourierInfo | CourierInfo[] | null; proof_path: string | null; stops?: typeof stops; batch?: BatchInfo | null;
      }>(`/deliveries/${id}`);
      setD(data.delivery);
      setPayment(data.payment ?? null);
      setHistory(data.history ?? []);
      setPoints(parsePoints(data.points));
      setProofPath(data.proof_path ?? null);
      setStops(data.stops ?? []);
      setBatch(data.batch ?? null);
      const ci = Array.isArray(data.courier_info) ? data.courier_info[0] ?? null : data.courier_info;
      setCourier(ci);
      if (ci?.lat && ci?.lng) setCourierPos({ lat: ci.lat, lng: ci.lng });
      else if (!data.delivery.courier_id) { setCourier(null); setCourierPos(null); }
    } catch (e) {
      if ((e as { status?: number }).status === 404) setNotFound(true);
    }
  }, [id]);

  useEffect(() => {
    load();
    // Tempo real pelo SSE; este intervalo é só rede de segurança se um evento
    // se perder — a posição do entregador nunca fica congelada na tela.
    const poll = setInterval(load, 15000);
    const off = subscribeEvents((event) => {
      const eventId = eventDeliveryId(event.data);
      if (eventId && eventId !== id) return;
      if (event.type === 'delivery.location.updated') {
        const pos = eventLatLng(event.data);
        if (pos) { setCourierPos(pos); return; }
        // O evento de localização não traz coordenadas (payload mínimo do
        // servidor): relê a entrega para pegar a posição nova na hora, sem
        // esperar o polling de 15 s — era isso que deixava o entregador
        // sair do quadro com o mapa parado.
        const now = Date.now();
        if (now - lastLocationLoad.current >= 3000) {
          lastLocationLoad.current = now;
          load();
        }
        return;
      }
      if (event.type === 'delivery.updated' || event.type === 'payment.updated') load();
    });
    return () => { clearInterval(poll); off(); };
  }, [id, load]);
  const proofUrl = useSignedUrl('delivery-proofs', proofPath);
  const avatarUrl = useSignedUrl('avatars', courier?.avatar_path);

  const active = d && ['courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning'].includes(d.status);
  const stopPins = remainingStopPins(stops);
  const target = d && (['picked_up', 'arrived_dropoff'].includes(d.status)
    ? (stopPins[0]?.position ?? points?.dropoff)
    : points?.pickup);
  const eta = useMemo(() => {
    if (!courierPos || !target) return null;
    // previsão aproximada: distância restante a ~25 km/h em área urbana
    return Math.round(haversine(courierPos, target) * 1.3 / 6.9);
  }, [courierPos, target]);

  if (notFound) return <ErrorScreen title="Entrega não encontrada" text="Ela pode ter sido removida ou não pertence à sua conta." />;
  if (!d || !points) return <FullScreenLoader />;

  // Pinos do que ainda falta: parada entregue some do mapa, as demais
  // ficam numeradas com a da vez em destaque. Entrega concluída/cancelada
  // não deixa pino de destino fantasma.
  const terminal = ['delivered', 'returned', 'cancelled'].includes(d.status);
  const markers: MapMarker[] = [
    { id: 'store', kind: 'store', position: points.pickup },
    ...(terminal ? []
      : stops.length
        ? stopPins.map((p): MapMarker => ({
            id: p.id, kind: 'dest', position: p.position, label: p.label, title: p.title,
            emphasis: p.current ? 'current' : 'queued',
          }))
        : [{ id: 'dest', kind: 'dest' as const, position: points.dropoff }]),
  ];
  if (active && courierPos) markers.push({ id: 'courier', kind: 'courier-busy', position: courierPos, title: courier?.full_name ? `${courier.full_name} · Ocupado (sua entrega)` : 'Seu entregador · Ocupado' });
  const reached = new Set(history.map((h) => h.event));

  const cancel = async (reason: string) => {
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ refund: string }>(`/deliveries/${d.id}/cancel`, { reason });
      setCancelOpen(false);
      setMsg(r.refund === 'none' ? 'Entrega cancelada.' : 'Entrega cancelada. O estorno do pagamento foi solicitado.');
      load();
    } catch (e) { setMsg(errorMessage(e)); }
    setBusy(false);
  };
  const act = async (action: 'retry-search' | 'confirm-return') => {
    setBusy(true); setMsg(null);
    try { await apiPost(`/deliveries/${d.id}/${action}`); await load(); } catch (e) { setMsg(errorMessage(e)); }
    setBusy(false);
  };

  return (
    <div className="min-h-dvh bg-white">
      <div className="relative [--go-map-attrib-bottom:2.5rem]">
        {/* Com o motoboy a caminho, a linha é a rota dele até a loja/cliente
            (posição arredondada p/ não redesenhar a cada GPS); antes da
            coleta/aceite, a rota coleta→entrega da cotação. */}
        <MapView center={points.pickup} markers={markers} polyline={active && courierPos ? undefined : d.route_polyline}
          routePoints={active && courierPos && target
            ? [{ lat: Math.round(courierPos.lat * 1000) / 1000, lng: Math.round(courierPos.lng * 1000) / 1000 }, target]
            : [points.pickup, ...(stops.length ? stopPins.map((p) => p.position) : [points.dropoff])]}
          follow={following && active && courierPos && target ? { position: courierPos, include: [target] } : null}
          onUserPan={() => setFollowing(false)}
          className="h-[52dvh] md:h-[58dvh] lg:h-[62dvh]" padding={70} />
        {active && courierPos && (
          following ? (
            <button onClick={() => setFollowing(true)} aria-label="Seguindo o entregador"
              className="glass absolute bottom-12 right-4 grid h-12 min-h-[44px] w-12 min-w-[44px] place-items-center rounded-2xl shadow-soft">
              <Navigation className="h-5 w-5 fill-brand-orange text-brand-orange" />
            </button>
          ) : (
            <button onClick={() => setFollowing(true)}
              className="absolute bottom-12 right-4 flex min-h-[44px] items-center gap-2 rounded-2xl bg-brand-black px-4 py-2.5 text-sm font-bold text-white shadow-lift">
              <Navigation className="h-4 w-4 text-brand-orange" /> Seguir entregador
            </button>
          )
        )}
        <button onClick={() => nav(-1)} className="glass absolute left-4 top-[calc(var(--go-top-banner,0px)+env(safe-area-inset-top,0px)+1rem)] grid h-11 w-11 place-items-center rounded-2xl shadow-soft" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></button>
        <Badge tone="dark" className="absolute right-4 top-[calc(var(--go-top-banner,0px)+env(safe-area-inset-top,0px)+1rem)]">{d.code}</Badge>
      </div>

      <motion.main initial={{ y: 30 }} animate={{ y: 0 }} className="relative -mt-8 mx-auto w-full max-w-xl rounded-t-4xl bg-white px-5 pb-16 pt-6 md:max-w-4xl md:px-8 lg:max-w-5xl">
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-black/10" />
        <h1 className="text-2xl font-bold">{STATUS_LABEL[d.status]}</h1>
        {msg && <div className="mt-3"><Alert tone="gray">{msg}</Alert></div>}

        {/* PAGAMENTO */}
        {d.status === 'awaiting_payment' && payment && (
          <Card className="mt-4">
            <p className="text-sm text-brand-muted">Pague para iniciarmos a busca pelo entregador. A confirmação é automática.</p>
            {payment.method === 'pix' && payment.pix_qr_code_base64 && (
              <>
                <img src={`data:image/png;base64,${payment.pix_qr_code_base64}`} alt="QR Code Pix" className="mx-auto mt-4 h-52 w-52 rounded-2xl" />
                <Button variant="outline" block className="mt-3" onClick={async () => { await navigator.clipboard.writeText(payment.pix_copy_paste ?? ''); setCopied(true); }}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}{copied ? 'Código copiado' : 'Copiar Pix copia e cola'}
                </Button>
              </>
            )}
            {payment.method === 'credit_card' && payment.invoice_url && (
              <a href={payment.invoice_url} target="_blank" rel="noopener noreferrer"><Button block className="mt-4"><ExternalLink className="h-4 w-4" />Pagar com cartão (ambiente seguro Asaas)</Button></a>
            )}
            <p className="mt-3 text-center font-display text-2xl font-bold">{brl(d.price_total_cents)}</p>
            <Badge tone="yellow" className="mx-auto mt-2 flex w-fit">Aguardando confirmação do pagamento</Badge>
          </Card>
        )}
        {d.status === 'payment_failed' && <div className="mt-4"><Alert tone="red">O pagamento não foi aprovado. Você pode cancelar e solicitar novamente.</Alert></div>}

        {/* BUSCANDO */}
        {d.status === 'searching' && (
          <div className="py-6 text-center">
            <Radar startedAt={d.search_started_at} />
            <p className="mt-6 font-semibold">Estamos procurando um entregador para você.</p>
            <p className="text-sm text-brand-muted">Ampliamos o raio de busca automaticamente.</p>
          </div>
        )}
        {d.status === 'no_courier' && (
          <div className="py-4 text-center">
            <Mascot art="scooter" className="mx-auto h-36" />
            <p className="mt-3 font-semibold">Nenhum entregador aceitou agora.</p>
            <p className="text-sm text-brand-muted">Busque novamente sem nova cobrança, ou cancele com estorno.</p>
            <Button className="mt-4" loading={busy} onClick={() => act('retry-search')}><RefreshCw className="h-4 w-4" />Buscar novamente</Button>
          </div>
        )}

        {/* ENTREGADOR */}
        {courier && (
          <Card className="mt-4">
            <div className="flex items-center gap-3">
              {avatarUrl ? (
                <a href={avatarUrl} target="_blank" rel="noopener noreferrer" aria-label={`Ampliar foto de ${courier.full_name}`} title="Toque para ampliar a foto">
                  <Avatar url={avatarUrl} name={courier.full_name} size={72} />
                </a>
              ) : <Avatar url={avatarUrl} name={courier.full_name} size={72} />}
              <div className="flex-1">
                <p className="font-bold">{courier.full_name}</p>
                <p className="text-sm text-brand-muted">{courier.vehicle} · {courier.color}</p>
                <span className="mt-1 inline-block rounded-lg bg-brand-black px-2 py-0.5 font-mono text-xs font-bold tracking-widest text-white">{courier.plate}</span>
              </div>
              {active && eta !== null && <div className="text-right"><p className="text-xs text-brand-muted">Previsão</p><p className="font-display text-xl font-bold">{minutes(eta)}</p></div>}
            </div>
            {active && courier.phone && (
              <div className="mt-4 grid grid-cols-2 gap-3">
                <a href={`tel:${courier.phone}`}><Button variant="outline" block><Phone className="h-4 w-4" />Ligar</Button></a>
                <a href={whatsappLink(courier.phone)} target="_blank" rel="noopener noreferrer"><Button variant="outline" block><MessageCircle className="h-4 w-4" />WhatsApp</Button></a>
              </div>
            )}
            {active && !courierPos && <p className="mt-3 text-xs text-brand-muted">Aguardando a localização do entregador…</p>}
          </Card>
        )}

        {batch && <div className="mt-4"><BatchSummary batch={batch} audience="merchant" /></div>}
        {['courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff'].includes(d.status) && d.courier_id && (
          <Card className="mt-4">
            <p className="font-semibold">Saiu outro pedido para a mesma rota?</p>
            <p className="text-sm text-brand-muted">
              Adicione a entrega para este mesmo entregador: se o destino ficar na rota dele,
              você paga só pelo trecho adicional e ela entra na fila dele.
            </p>
            <Button block size="lg" className="mt-4" onClick={() => setAddRouteOpen(true)}>
              Adicionar entrega nesta rota
            </Button>
          </Card>
        )}
        {d.added_to_delivery_id && (
          <div className="mt-4"><Alert>
            Esta entrega foi <b>adicionada na mesma rota</b> de outra corrida
            {d.queue_position ? <> — posição <b>{d.queue_position}ª</b> na fila do entregador</> : null}.
            Ela tem os 30 minutos dela quando virar a da vez.
          </Alert></div>
        )}
        {/* CLIENTE FINAL — telefone visível com WhatsApp, sem caçar nos detalhes */}
        <CustomerContact
          className="mt-4"
          name={d.recipient_name}
          phone={d.recipient_phone}
          whatsappText={`Olá, ${d.recipient_name}! Aqui é da ${d.pickup_name}. Sua entrega está a caminho pela GOLEVA.`}
        />

        {d.status === 'returning' && (
          <Card className="mt-4">
            <p className="font-semibold">O entregador está devolvendo o pedido.</p>
            <p className="text-sm text-brand-muted">{history.filter((h) => h.event === 'incident').at(-1)?.reason}</p>
            <Button block className="mt-4" loading={busy} onClick={() => act('confirm-return')}>Confirmar que recebi o pedido de volta</Button>
          </Card>
        )}
        {d.status === 'returned' && (
          <Card className="mt-4">
            <p className="font-semibold">Pedido devolvido à loja.</p>
            <p className="text-sm text-brand-muted">A corrida foi cobrada normalmente e o entregador recebeu pelo percurso. Se algo estiver errado, conteste — vai direto ao suporte GOLEVA, sem estorno automático.</p>
            <Button variant="outline" block className="mt-4" loading={busy} onClick={async () => {
              setBusy(true); setMsg(null);
              try {
                await apiPost('/occurrences', { delivery_id: d.id, reason: 'return_contested', description: 'Lojista contestou a devolução desta corrida.' });
                setMsg('Contestação enviada ao suporte GOLEVA. Veja em Ocorrências.');
              } catch (e) { setMsg(errorMessage(e)); }
              setBusy(false);
            }}>Contestar devolução</Button>
          </Card>
        )}
        {d.status === 'cancelled' && (
          <div className="mt-4"><Alert tone={d.cancel_reason?.includes('desvio de rota') || d.cancel_reason?.includes('Cancelada por prazo') ? 'red' : 'gray'}>
            {d.cancel_reason?.includes('desvio de rota')
              ? <><strong>Cancelada por desvio de rota.</strong> O entregador saiu da rota após a coleta e o valor foi estornado para os seus créditos.</>
              : d.cancel_reason?.includes('Cancelada por prazo')
                ? <><strong>Cancelada por prazo.</strong> Passou do prazo de entrega e o valor foi estornado para os seus créditos.</>
                : <>Cancelada: {d.cancel_reason}</>}
          </Alert></div>
        )}
        {['delivered', 'returned'].includes(d.status) && (
          <DeliveryRatingCard deliveryId={d.id} targetLabel="o motoboy" />
        )}
        {proofUrl && <Card className="mt-4"><p className="mb-2 text-sm font-semibold">Comprovante da entrega</p><img src={proofUrl} alt="Comprovante" className="w-full rounded-2xl" /></Card>}

        {stops.length > 1 && (
          <Card className="mt-4">
            <p className="mb-3 font-semibold">Paradas da rota</p>
            <ol className="space-y-2">
              {stops.map((x) => (
                <li key={x.seq} className="flex items-center gap-3 text-sm">
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-extrabold text-white ${x.status === 'delivered' ? 'bg-emerald-500' : 'bg-brand-black'}`}>
                    {x.status === 'delivered' ? '✓' : String(x.seq).padStart(2, '0')}
                  </span>
                  <span className="flex-1">{x.recipient_name} · {x.address}{x.number ? `, ${x.number}` : ''}{x.district ? ` - ${x.district}` : ''}</span>
                  <span className="text-xs font-semibold text-brand-muted">{x.status === 'delivered' ? 'Entregue' : 'Aguardando'}</span>
                </li>
              ))}
            </ol>
          </Card>
        )}
        {/* RESUMO */}
        {/* Detalhes empilhados: um embaixo do outro, leitura de cima para baixo */}
        <Card className="mt-4 space-y-2.5 text-sm">
          <Row k="Destinatário" v={d.recipient_name} />
          <Row k="Entrega" v={`${d.dropoff_address}, ${d.dropoff_number} - ${d.dropoff_district}`} />
          <Row k="Encomenda" v={CATEGORY_LABEL[d.package_category]} />
          {d.merchant_order_number && <Row k="Pedido" v={d.merchant_order_number} />}
          <Row k="Distância" v={`${km(d.distance_m)} · ${minutes(d.duration_s)}`} />
          <Row k="Valor" v={brl(d.price_total_cents)} />
          <Row k="Pagamento" v={`${d.payment_method === 'pix' ? 'Pix' : d.payment_method === 'app_credits' ? 'Créditos do app' : 'Cartão'}${payment ? ` · ${payment.status === 'confirmed' ? 'confirmado' : payment.status === 'refunded' ? 'estornado' : payment.status === 'refund_requested' ? 'estorno solicitado' : payment.status === 'failed' ? 'recusado' : 'pendente'}` : ''}`} />
          {payment?.receipt_url && <a href={payment.receipt_url} target="_blank" rel="noopener noreferrer" className="block font-semibold text-brand-orange">Ver comprovante de pagamento</a>}
        </Card>

        {/* LINHA DO TEMPO */}
        <h2 className="mb-3 mt-6 text-lg font-bold">Linha do tempo</h2>
        <ol className="relative space-y-4 border-l-2 border-black/5 pl-6">
          {TIMELINE.map((s) => {
            const ev = history.find((h) => h.event === s.event);
            return (
              <li key={s.event} className="relative">
                <span className={`absolute -left-[31px] top-0.5 grid h-4 w-4 place-items-center rounded-full ${ev ? 'bg-brand-orange' : 'bg-black/10'}`}>
                  {ev && <Check className="h-2.5 w-2.5 text-white" />}
                </span>
                <p className={ev ? 'font-semibold' : 'text-brand-muted'}>{s.label}</p>
                {ev && <p className="text-xs text-brand-muted">{dateTime(ev.created_at)}</p>}
              </li>
            );
          })}
          {history.filter((h) => ['incident', 'courier_released', 'cancelled', 'no_courier', 'returning', 'returned', 'payment_confirmed', 'payment_failed'].includes(h.event)).map((h) => (
            <li key={h.id} className="relative">
              <span className="absolute -left-[31px] top-0.5 h-4 w-4 rounded-full bg-brand-yellow" />
              <p className="text-sm font-semibold">{STATUS_LABEL[h.event] ?? { incident: 'Ocorrência', courier_released: 'Entregador desistiu — nova busca', payment_confirmed: 'Pagamento confirmado' }[h.event] ?? h.event}</p>
              <p className="text-xs text-brand-muted">{time(h.created_at)}{h.reason ? ` · ${h.reason}` : ''}</p>
            </li>
          ))}
        </ol>
        {!reached.has('delivered') && ['awaiting_payment', 'payment_failed', 'searching', 'no_courier', 'courier_assigned', 'arrived_pickup'].includes(d.status) && (
          <Button variant="danger" block className="mt-8" onClick={() => setCancelOpen(true)}><X className="h-4 w-4" />Cancelar entrega</Button>
        )}
        <Link to="/lojista/entregas" className="mt-4 block text-center text-sm font-semibold text-brand-muted">Ver todas as entregas</Link>
      </motion.main>
      <AddToRouteSheet open={addRouteOpen} onClose={() => setAddRouteOpen(false)}
        anchorId={d.id} anchorCode={d.code} storePoint={points.pickup} courierName={courier?.full_name}
        batchTotalCents={batch?.total_cents ?? d.price_total_cents} />
      <CancelSheet open={cancelOpen} onClose={() => setCancelOpen(false)} onConfirm={cancel} busy={busy} />
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4"><span className="text-brand-muted">{k}</span><span className="text-right font-medium">{v}</span></div>;
}

const REASONS = ['Cliente desistiu', 'Pedido com problema', 'Demora para encontrar entregador', 'Endereço incorreto', 'Outro motivo'];
function CancelSheet({ open, onClose, onConfirm, busy }: { open: boolean; onClose: () => void; onConfirm: (r: string) => void; busy: boolean }) {
  const [reason, setReason] = useState(REASONS[0]);
  const [other, setOther] = useState('');
  return (
    <Sheet open={open} onClose={onClose} title="Cancelar entrega">
      <div className="space-y-2">
        {REASONS.map((r) => (
          <label key={r} className="flex items-center gap-3 rounded-2xl border border-black/10 p-3.5">
            <input type="radio" checked={reason === r} onChange={() => setReason(r)} className="h-5 w-5 accent-brand-orange" />{r}
          </label>
        ))}
        {reason === 'Outro motivo' && <Field label="Descreva"><Textarea value={other} onChange={(e) => setOther(e.target.value)} maxLength={300} /></Field>}
        <p className="pt-2 text-xs text-brand-muted">Se o pagamento já foi confirmado, o estorno é solicitado automaticamente.</p>
        <Button variant="danger" block size="lg" loading={busy} disabled={reason === 'Outro motivo' && other.trim().length < 3}
          onClick={() => onConfirm(reason === 'Outro motivo' ? other.trim() : reason)}>Confirmar cancelamento</Button>
      </div>
    </Sheet>
  );
}
