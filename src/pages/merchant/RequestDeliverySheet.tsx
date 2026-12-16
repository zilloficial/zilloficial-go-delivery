import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock, CreditCard, FileText, MapPin, Package, Pill, QrCode, Route, ShoppingBag, Store, Trash2, TriangleAlert, Utensils, Wallet } from 'lucide-react';
import { Alert, Button, Chips, Field, Input, Sheet, Spinner, Steps, Textarea } from '@/components/ui';
import { LocationPicker } from '@/components/map/LocationPicker';
import { MapView, type RouteInfo } from '@/components/map/MapView';
import { reverseGeocode } from '@/components/map/AddressSearch';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useCapabilities } from '@/hooks/useCapabilities';
import { brl, isValidPhone, km, maskPhone, minutes, onlyDigits } from '@/lib/format';
import type { LatLng } from '@/lib/geo';
import { fareForDistance, normalizePricing, type DistancePricing, type RawPricing } from '@/lib/pricing';
import { balanceWarning, isInsufficientCredits, type RechargeOptions } from '@/lib/monetization';
import type { Merchant, MerchantAddress } from '@/hooks/useMerchant';

type Category = 'food' | 'documents' | 'medicine' | 'small_parcel' | 'other';
type Size = 'small' | 'medium' | 'large';
interface Quote { id: string; distance_m: number; duration_s: number; route_polyline: string | null; total_cents: number; expires_at: string; zone_name?: string | null }

const fullAddress = (a: MerchantAddress) => `${a.street}, ${a.number}${a.complement ? ' - ' + a.complement : ''} - ${a.district}, ${a.city}/${a.state}`;

export default function RequestDeliverySheet({ open, onClose, merchant, address, phone, preferredCourier }: {
  open: boolean; onClose: () => void; merchant: Merchant; address: MerchantAddress; phone: string | null;
  preferredCourier?: { id: string; name: string } | null;
}) {
  const nav = useNavigate();
  const { caps } = useCapabilities();
  const storePoint = { lat: address.lat, lng: address.lng };
  const [step, setStep] = useState(0);
  const [err, setErr] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  // coleta
  const [changePickup, setChangePickup] = useState(false);
  const [pickupPoint, setPickupPoint] = useState<LatLng>(storePoint);
  const [pickupAddr, setPickupAddr] = useState(fullAddress(address));
  const [pickupNotes, setPickupNotes] = useState('');
  // destino
  const [dest, setDest] = useState({ name: '', phone: '', street: '', number: '', complement: '', district: '', city: address.city, state: address.state, reference: '' });
  const [destPoint, setDestPoint] = useState<LatLng | null>(null);
  // encomenda
  const [category, setCategory] = useState<Category>('food');
  const [size, setSize] = useState<Size>('small');
  const [notes, setNotes] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  // Paradas extras da rota (02, 03...), na ordem que o motoboy vai seguir.
  interface ExtraStop { name: string; phone: string; street: string; number: string; district: string; point: LatLng | null }
  const [extraStops, setExtraStops] = useState<ExtraStop[]>([]);
  // resumo
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [payment, setPayment] = useState<'pix' | 'credit_card' | 'app_credits'>('app_credits');
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [walletOpts, setWalletOpts] = useState<(RechargeOptions & {
    balance_cents: number; reserved_cents: number; available_cents?: number;
  }) | null>(null);
  const [creating, setCreating] = useState(false);
  const [thirdPartyPixAck, setThirdPartyPixAck] = useState(false);
  // traçar rota tocando no mapa
  const [routeInfo, setRouteInfo] = useState<RouteInfo | null>(null);
  const [pricing, setPricing] = useState<DistancePricing | null>(null);
  useEffect(() => {
    if (open) apiGet<{ pricing: RawPricing }>('/pricing')
      .then((r) => setPricing(r.pricing ? normalizePricing(r.pricing) : null))
      .catch(() => setPricing(null));
  }, [open]);
  // Prévia pela tabela de distância (km iniciado por faixa); o valor final
  // é sempre o da cotação do servidor.
  const estimateCents = routeInfo && pricing
    ? fareForDistance(routeInfo.distance_m, pricing)
    : null;

  const fillDestFromPoint = async (pt: LatLng) => {
    const place = await reverseGeocode(pt);
    if (place) setDest((d) => ({ ...d, street: place.street || d.street, number: place.number || d.number, district: place.district || d.district, city: place.city || d.city, state: place.state || d.state }));
  };
  const fillExtraFromPoint = async (i: number, pt: LatLng) => {
    const place = await reverseGeocode(pt);
    if (place) setExtraStops((a) => a.map((y, j) => j === i ? { ...y, street: place.street || y.street, number: place.number || y.number, district: place.district || y.district } : y));
  };
  /** Toque no mapa: primeira parada vira o destino (01), seguintes viram 02, 03… */
  const addStopAt = (pt: LatLng) => {
    if (!destPoint) { setDestPoint(pt); void fillDestFromPoint(pt); return; }
    setExtraStops((a) => {
      const next = [...a, { name: '', phone: '', street: '', number: '', district: '', point: pt }];
      void fillExtraFromPoint(next.length - 1, pt);
      return next;
    });
  };
  const removeStop = (i: number) => {
    if (i > 0) { setExtraStops((a) => a.filter((_, j) => j !== i - 1)); return; }
    // remover a 01 promove a 02 (se houver) para destino
    const [first, ...rest] = extraStops;
    if (first?.point) {
      setDestPoint(first.point);
      setDest((d) => ({ ...d, name: first.name || d.name, phone: first.phone || d.phone, street: first.street, number: first.number, district: first.district }));
      setExtraStops(rest);
    } else setDestPoint(null);
  };
  const stopPoints: LatLng[] = [...(destPoint ? [destPoint] : []), ...extraStops.flatMap((x) => x.point ? [x.point] : [])];

  useEffect(() => { if (!open) { setStep(0); setQuote(null); setGeneral(null); } }, [open]);
  useEffect(() => {
    if (!open) return;
    // Saldo DISPONÍVEL (total − reservado) + aviso/bloqueio vêm de options;
    // /merchant/credits é só reserva caso options falhe.
    apiGet<RechargeOptions & { balance_cents: number; reserved_cents: number; available_cents?: number }>(
      '/merchant/recharge/options')
      .then((r) => {
        setWalletOpts(r);
        setCreditBalance(r.available_cents ?? r.balance_cents - r.reserved_cents);
      })
      .catch(() => {
        setWalletOpts(null);
        apiGet<{ balance_cents: number; reserved_cents?: number; available_cents?: number }>('/merchant/credits')
          .then((r) => setCreditBalance(r.available_cents ?? r.balance_cents - (r.reserved_cents ?? 0)))
          .catch(() => setCreditBalance(null));
      });
  }, [open]);

  const warn = balanceWarning({
    availableCents: creditBalance, baseFareCents: walletOpts?.base_fare_cents,
    estimatedRidesLeft: walletOpts?.estimated_rides_left,
    lowBalanceWarning: walletOpts?.low_balance_warning,
    canCallCouriers: walletOpts?.can_call_couriers,
  });
  /** Saldo não cobre esta cotação (ou servidor diz que não pode chamar). */
  const insufficientForQuote = !!quote && creditBalance != null && creditBalance < quote.total_cents;
  const callBlocked = warn.level === 'blocked' || insufficientForQuote;

  const goRecharge = () => { onClose(); nav('/lojista/financeiro#recarregar'); };

  const validate = () => {
    const e: Record<string, string> = {};
    if (step === 1) {
      if (dest.name.trim().length < 2) e.name = 'Informe o nome';
      if (!isValidPhone(dest.phone)) e.phone = 'Telefone inválido';
      if (!dest.street) e.street = 'Obrigatório';
      if (!dest.number) e.number = 'Obrigatório';
      if (!dest.district) e.district = 'Obrigatório';
      if (!destPoint) e.point = 'Marque o destino no mapa';
      extraStops.forEach((x, i) => {
        if (x.name.trim().length < 2 || !x.street || !x.point) e[`stop${i}`] = `Parada ${String(i + 2).padStart(2, '0')}: informe destinatário, rua e marque no mapa`;
      });
    }
    setErr(e);
    return !Object.keys(e).length;
  };

  const goQuote = async () => {
    setStep(3); setQuote(null); setGeneral(null); setQuoting(true);
    try {
      const r = await apiPost<{ quote: Quote }>('/deliveries/quote', { pickup: pickupPoint, dropoff: destPoint, stops: extraStops.map((x) => x.point!) });
      setQuote(r.quote);
    } catch (e) { setGeneral(errorMessage(e)); }
    setQuoting(false);
  };

  const next = () => { if (!validate()) return; if (step === 2) goQuote(); else setStep((s) => s + 1); };

  const confirm = async () => {
    if (!quote || callBlocked) return;
    setCreating(true); setGeneral(null);
    try {
      const r = await apiPost<{ delivery_id: string }>('/deliveries', {
        quote_id: quote.id,
        pickup: { name: merchant.trade_name, phone: merchant.business_phone ?? phone ?? undefined, address: pickupAddr, notes: pickupNotes || undefined },
        recipient: { name: dest.name.trim(), phone: onlyDigits(dest.phone) },
        dropoff: { address: dest.street, number: dest.number, complement: dest.complement || undefined, district: dest.district, city: dest.city || undefined, state: dest.state || undefined, reference: dest.reference || undefined },
        package: { category, size, notes: notes || undefined, order_number: orderNumber || undefined },
        payment_method: payment,
        third_party_pix_acknowledged: thirdPartyPixAck,
        stops: extraStops.length ? [
          { recipient_name: dest.name.trim(), recipient_phone: onlyDigits(dest.phone), address: dest.street, number: dest.number, district: dest.district, lat: destPoint!.lat, lng: destPoint!.lng },
          ...extraStops.map((x) => ({ recipient_name: x.name.trim(), recipient_phone: x.phone ? onlyDigits(x.phone) : undefined, address: x.street, number: x.number || undefined, district: x.district || undefined, lat: x.point!.lat, lng: x.point!.lng })),
        ] : undefined,
        preferred_courier_id: preferredCourier?.id,
      });
      onClose();
      nav(`/lojista/entregas/${r.delivery_id}`);
    } catch (e) {
      setGeneral(isInsufficientCredits(e)
        ? 'Saldo insuficiente para esta entrega. Recarregue sua carteira e tente de novo.'
        : errorMessage(e));
    }
    setCreating(false);
  };

  const titles = ['Coleta', 'Destino', 'Encomenda', 'Resumo'];
  return (
    <Sheet open={open} onClose={onClose} title={titles[step]} full>
      <Steps total={4} current={step} />
      {step < 3 && warn.level === 'blocked' && (
        <div className="mt-4">
          <Alert tone="red" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
            <b>Saldo insuficiente para chamar entregadores</b>
            {creditBalance != null && <> ({brl(creditBalance)} disponível)</>}.
            Recarregue para conseguir confirmar a entrega.
            <Button block size="lg" className="mt-3" onClick={goRecharge}>
              <Wallet className="h-5 w-5" /> Recarregar carteira
            </Button>
          </Alert>
        </div>
      )}
      {step < 3 && warn.level === 'low' && (
        <div className="mt-4">
          <Alert tone="orange" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
            <b>Seu saldo está acabando</b>
            {warn.ridesLeft != null && <> — faltam ~{warn.ridesLeft} {warn.ridesLeft === 1 ? 'entrega estimada' : 'entregas estimadas'}</>}.{' '}
            <button type="button" onClick={goRecharge} className="font-bold text-brand-orange">
              Recarregar agora
            </button>
          </Alert>
        </div>
      )}
      <AnimatePresence mode="wait">
        <motion.div key={step} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} className="mt-5 space-y-4">
          {step === 0 && (
            <>
              <div className="card flex items-start gap-3 p-4">
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-go-gradient text-white"><Store className="h-5 w-5" /></div>
                <div className="flex-1">
                  <p className="font-semibold">{merchant.trade_name}</p>
                  <p className="text-sm text-brand-muted">{pickupAddr}</p>
                </div>
              </div>
              <button className="text-sm font-semibold text-brand-orange" onClick={() => setChangePickup((v) => !v)}>
                {changePickup ? 'Usar endereço do estabelecimento' : 'Alterar endereço de coleta'}
              </button>
              {changePickup && (
                <LocationPicker value={pickupPoint} bias={storePoint} onChange={setPickupPoint}
                  onPlace={(p) => setPickupAddr(p.formatted)} />
              )}
              <Field label="Observações para retirada"><Textarea value={pickupNotes} onChange={(e) => setPickupNotes(e.target.value)} placeholder="Ex.: retirar no balcão dos fundos" maxLength={500} /></Field>
            </>
          )}
          {step === 1 && (
            <>
              <div className="overflow-hidden rounded-[1.75rem] ring-1 ring-black/5">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-brand-black px-4 py-3 text-white">
                  <p className="flex items-center gap-2 font-display font-extrabold"><Route className="h-5 w-5 text-brand-orange" /> Trace a rota no mapa</p>
                  <p className="text-xs text-white/60">Toque para marcar 01, 02, 03… · arraste para mover</p>
                </div>
                <div className="relative">
                  {/* Altura fixa em px (não dvh): rolar o modal não encolhe nem
                      estica o mapa quando a barra do navegador recolhe. */}
                  <MapView center={pickupPoint} zoom={14} className="h-[340px] shrink-0 touch-none sm:h-[380px] md:h-[440px] lg:h-[480px]" padding={50}
                    onMapClick={addStopAt} onRouteInfo={setRouteInfo}
                    routePoints={stopPoints.length ? [pickupPoint, ...stopPoints] : undefined}
                    markers={[
                      { id: 'store', kind: 'store', position: pickupPoint },
                      ...(destPoint ? [{ id: 'stop-0', kind: 'dest' as const, label: '01', position: destPoint, draggable: true,
                        onDragEnd: (pt: LatLng) => { setDestPoint(pt); void fillDestFromPoint(pt); } }] : []),
                      ...extraStops.flatMap((x, i) => x.point ? [{ id: `stop-${i + 1}`, kind: 'dest' as const,
                        label: String(i + 2).padStart(2, '0'), position: x.point, draggable: true,
                        onDragEnd: (pt: LatLng) => { setExtraStops((a) => a.map((y, j) => j === i ? { ...y, point: pt } : y)); void fillExtraFromPoint(i, pt); } }] : []),
                    ]} />
                  {stopPoints.length === 0 && (
                    <p className="glass pointer-events-none absolute bottom-3 left-1/2 w-max max-w-[92%] -translate-x-1/2 rounded-2xl px-3 py-2 text-center text-xs font-semibold shadow-soft">
                      Toque no mapa para marcar a primeira entrega
                    </p>
                  )}
                </div>
                <div className="grid gap-2 bg-white p-3 md:grid-cols-2">
                  {stopPoints.map((_, i) => (
                    <div key={i} className="flex items-center gap-3 rounded-2xl bg-brand-bg px-3 py-2 text-sm">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-black font-display text-xs font-extrabold text-white">{String(i + 1).padStart(2, '0')}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {i === 0
                          ? [dest.street && `${dest.street}${dest.number ? `, ${dest.number}` : ''}`, dest.district].filter(Boolean).join(' - ') || 'Buscando endereço…'
                          : [extraStops[i - 1]?.street && `${extraStops[i - 1].street}${extraStops[i - 1].number ? `, ${extraStops[i - 1].number}` : ''}`, extraStops[i - 1]?.district].filter(Boolean).join(' - ') || 'Buscando endereço…'}
                      </span>
                      <button type="button" aria-label={`Remover parada ${String(i + 1).padStart(2, '0')}`} onClick={() => removeStop(i)}
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  ))}
                  {routeInfo && stopPoints.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-1 pt-1 text-sm font-semibold">
                      <span className="flex items-center gap-1.5"><Route className="h-4 w-4 text-brand-orange" />{km(routeInfo.distance_m)}</span>
                      <span className="flex items-center gap-1.5"><Clock className="h-4 w-4 text-brand-orange" />{minutes(routeInfo.duration_s)}</span>
                      {estimateCents != null && <span className="ml-auto font-display text-lg font-extrabold">{brl(estimateCents)}</span>}
                    </div>
                  )}
                  <p className="flex items-start gap-1.5 px-1 text-xs text-brand-muted">
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-orange" />
                    O endereço é aproximado pelo ponto marcado — confira abaixo e complete nome e telefone de cada parada. Valor final confirmado no resumo.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Destinatário" error={err.name}><Input value={dest.name} onChange={(e) => setDest({ ...dest, name: e.target.value })} /></Field>
                <Field label="Telefone" error={err.phone}><Input inputMode="tel" value={dest.phone} onChange={(e) => setDest({ ...dest, phone: maskPhone(e.target.value) })} /></Field>
              </div>
              <LocationPicker kind="dest" value={destPoint} bias={storePoint} onChange={setDestPoint}
                onPlace={(p) => setDest((d) => ({ ...d, street: p.street || d.street, number: p.number || d.number, district: p.district || d.district, city: p.city || d.city, state: p.state || d.state }))} />
              {err.point && <p className="text-xs font-medium text-red-600">{err.point}</p>}
              <div className="grid grid-cols-[1fr_100px] gap-3">
                <Field label="Rua" error={err.street}><Input value={dest.street} onChange={(e) => setDest({ ...dest, street: e.target.value })} /></Field>
                <Field label="Número" error={err.number}><Input value={dest.number} onChange={(e) => setDest({ ...dest, number: e.target.value })} /></Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Bairro" error={err.district}><Input value={dest.district} onChange={(e) => setDest({ ...dest, district: e.target.value })} /></Field>
                <Field label="Complemento"><Input value={dest.complement} onChange={(e) => setDest({ ...dest, complement: e.target.value })} /></Field>
              </div>
              <Field label="Ponto de referência"><Input value={dest.reference} onChange={(e) => setDest({ ...dest, reference: e.target.value })} /></Field>
              <div className="rounded-3xl border border-dashed border-black/15 p-4">
                <p className="font-semibold">Rota com mais entregas?</p>
                <p className="text-sm text-brand-muted">Adicione paradas na ordem exata (01 é o destino acima). O motoboy segue 01 → 02 → 03… numa saída só, e o valor é calculado pela rota completa.</p>
                {extraStops.map((x, i) => (
                  <div key={i} className="mt-4 space-y-3 rounded-2xl bg-brand-bg p-3">
                    <div className="flex items-center justify-between">
                      <span className="rounded-full bg-brand-black px-3 py-1 text-sm font-bold text-white">Parada {String(i + 2).padStart(2, '0')}</span>
                      <div className="flex gap-2 text-sm font-semibold">
                        {i > 0 && <button type="button" className="text-brand-orange" onClick={() => setExtraStops((a) => { const b = [...a]; [b[i - 1], b[i]] = [b[i], b[i - 1]]; return b; })}>↑ subir</button>}
                        {i < extraStops.length - 1 && <button type="button" className="text-brand-orange" onClick={() => setExtraStops((a) => { const b = [...a]; [b[i + 1], b[i]] = [b[i], b[i + 1]]; return b; })}>↓ descer</button>}
                        <button type="button" className="text-red-600" onClick={() => setExtraStops((a) => a.filter((_, j) => j !== i))}>remover</button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Destinatário"><Input value={x.name} onChange={(e) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, name: e.target.value } : y))} /></Field>
                      <Field label="Telefone"><Input inputMode="tel" value={x.phone} onChange={(e) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, phone: maskPhone(e.target.value) } : y))} /></Field>
                    </div>
                    <LocationPicker kind="dest" value={x.point} bias={storePoint}
                      onChange={(pt) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, point: pt } : y))}
                      onPlace={(pl) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, street: pl.street || y.street, number: pl.number || y.number, district: pl.district || y.district } : y))} />
                    <div className="grid grid-cols-[1fr_100px] gap-3">
                      <Field label="Rua"><Input value={x.street} onChange={(e) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, street: e.target.value } : y))} /></Field>
                      <Field label="Número"><Input value={x.number} onChange={(e) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, number: e.target.value } : y))} /></Field>
                    </div>
                    <Field label="Bairro"><Input value={x.district} onChange={(e) => setExtraStops((a) => a.map((y, j) => j === i ? { ...y, district: e.target.value } : y))} /></Field>
                    {err[`stop${i}`] && <p className="text-xs font-medium text-red-600">{err[`stop${i}`]}</p>}
                  </div>
                ))}
                <Button variant="outline" className="mt-4" onClick={() => setExtraStops((a) => [...a, { name: '', phone: '', street: '', number: '', district: '', point: null }])}>
                  + Adicionar parada {String(extraStops.length + 2).padStart(2, '0')}
                </Button>
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <Field label="Tipo de encomenda">
                <Chips value={category} onChange={setCategory} options={[
                  { value: 'food', label: 'Alimentação', icon: <Utensils className="h-4 w-4" /> },
                  { value: 'documents', label: 'Documentos', icon: <FileText className="h-4 w-4" /> },
                  { value: 'medicine', label: 'Medicamentos', icon: <Pill className="h-4 w-4" /> },
                  { value: 'small_parcel', label: 'Pequenos volumes', icon: <Package className="h-4 w-4" /> },
                  { value: 'other', label: 'Outros', icon: <ShoppingBag className="h-4 w-4" /> },
                ]} />
              </Field>
              <Field label="Tamanho">
                <Chips value={size} onChange={setSize} options={[{ value: 'small', label: 'Pequeno' }, { value: 'medium', label: 'Médio' }, { value: 'large', label: 'Grande (cabe no baú)' }]} />
              </Field>
              <Field label="Nº do pedido no seu sistema (opcional)"><Input value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} maxLength={60} /></Field>
              <Field label="Observações"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Ex.: frágil, manter na horizontal" /></Field>
              <p className="text-sm text-brand-muted">Confirmação simples: o motoboy só toca em "Entreguei" em cada parada, sem código.</p>
            </>
          )}
          {step === 3 && (
            <>
              {quoting && <div className="grid h-64 place-items-center"><div className="text-center"><Spinner className="mx-auto" /><p className="mt-2 text-sm text-brand-muted">Calculando a rota real…</p></div></div>}
              {quote && (
                <>
                  <MapView center={pickupPoint} polyline={quote.route_polyline} routePoints={[pickupPoint, destPoint!, ...extraStops.map((x) => x.point!)]} className="h-[300px] shrink-0 touch-none rounded-3xl md:h-[380px]" padding={40}
                    markers={[{ id: 'a', kind: 'store', position: pickupPoint }, { id: 'b', kind: 'dest', label: '01', position: destPoint! }, ...extraStops.map((x, i) => ({ id: `s${i}`, kind: 'dest' as const, label: String(i + 2).padStart(2, '0'), position: x.point! }))]} />
                  <div className="card space-y-3 p-4 text-sm">
                    <div><p className="text-xs text-brand-muted">Coleta</p><p className="font-medium">{pickupAddr}</p></div>
                    <div><p className="text-xs text-brand-muted">Parada 01</p><p className="font-medium">{dest.street}, {dest.number} - {dest.district} · {dest.name}</p></div>
                    {extraStops.map((x, i) => (
                      <div key={i}><p className="text-xs text-brand-muted">Parada {String(i + 2).padStart(2, '0')}</p><p className="font-medium">{x.street}, {x.number} - {x.district} · {x.name}</p></div>
                    ))}
                    <div className="grid grid-cols-2 gap-3 border-t border-black/5 pt-3">
                      <div className="flex items-center gap-2"><Route className="h-4 w-4 text-brand-orange" />{km(quote.distance_m)}</div>
                      <div className="flex items-center gap-2"><Clock className="h-4 w-4 text-brand-orange" />{minutes(quote.duration_s)}</div>
                    </div>
                  </div>
                  <Field label="Forma de pagamento">
                    <Chips value={payment} onChange={setPayment} options={[
                      { value: 'app_credits', label: `Créditos do app${creditBalance != null ? ` · ${brl(creditBalance)}` : ''}`, icon: <Wallet className="h-4 w-4" /> },
                      { value: 'pix', label: 'Pix', icon: <QrCode className="h-4 w-4" /> },
                      { value: 'credit_card', label: 'Cartão de crédito', icon: <CreditCard className="h-4 w-4" /> },
                    ]} />
                  </Field>
                  {payment === 'pix' && dest.name.trim().toLowerCase() !== merchant.trade_name.trim().toLowerCase() && (
                    <label className="flex items-start gap-3 rounded-2xl border border-black/10 p-3 text-sm">
                      <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[#FF5A00]" checked={thirdPartyPixAck}
                        onChange={(e) => setThirdPartyPixAck(e.target.checked)} />
                      <span>Confirmo que <b>{dest.name.trim() || 'o destinatário'}</b> está ciente de que vai receber o Pix desta entrega.</span>
                    </label>
                  )}
                  {payment !== 'app_credits' && !caps?.payments && <Alert>Pagamento avulso ainda não configurado. Use os créditos da carteira — recarregue com Pix ou cartão na Minha Carteira.</Alert>}
                  {callBlocked && (
                    <Alert tone="red" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
                      <b>Saldo insuficiente para chamar entregadores.</b>{' '}
                      {creditBalance != null
                        ? <>Você tem {brl(creditBalance)} disponível e esta entrega custa {brl(quote.total_cents)}.</>
                        : <>Recarregue sua carteira para confirmar esta entrega.</>}
                      <Button block size="lg" className="mt-3" onClick={goRecharge}>
                        <Wallet className="h-5 w-5" /> Recarregar carteira
                      </Button>
                    </Alert>
                  )}
                  {!callBlocked && warn.level === 'low' && (
                    <Alert tone="orange" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
                      <b>Seu saldo está acabando.</b>{' '}
                      {warn.ridesLeft != null
                        ? <>Depois desta, faltam ~{warn.ridesLeft} {warn.ridesLeft === 1 ? 'entrega estimada' : 'entregas estimadas'} na tarifa mínima. </>
                        : null}
                      <button type="button" onClick={goRecharge} className="font-bold text-brand-orange">
                        Recarregar agora
                      </button>
                    </Alert>
                  )}
                  {preferredCourier && <Alert>Chamada direcionada para <b>{preferredCourier.name}</b> — ele recebe a oferta primeiro.</Alert>}
                  <div className="flex items-end justify-between rounded-3xl bg-brand-black p-5 text-white">
                    <div><p className="text-sm text-white/60">Valor da entrega{quote.zone_name ? ` · zona ${quote.zone_name}` : ''}</p><p className="font-display text-3xl font-extrabold">{brl(quote.total_cents)}</p></div>
                    <p className="text-xs text-white/50">{extraStops.length ? `rota completa · ${extraStops.length + 1} paradas` : 'calculado pela rota'}</p>
                  </div>
                </>
              )}
            </>
          )}
        </motion.div>
      </AnimatePresence>
      {general && <div className="mt-4"><Alert tone="red">{general}</Alert></div>}
      <div className="sticky bottom-0 mt-6 flex flex-wrap gap-3 bg-white pb-1 pt-2">
        {step > 0 && <Button variant="outline" size="lg" onClick={() => setStep((s) => s - 1)} disabled={creating}>Voltar</Button>}
        {step < 3 && <Button size="lg" block onClick={next}>Continuar</Button>}
        {step === 3 && (quote
          ? <Button size="lg" block loading={creating} disabled={callBlocked || (payment === 'app_credits' ? creditBalance == null : !caps?.payments || (payment === 'pix' && dest.name.trim().toLowerCase() !== merchant.trade_name.trim().toLowerCase() && !thirdPartyPixAck))} onClick={confirm}>
              {callBlocked ? 'Saldo insuficiente — recarregue para chamar' : 'Confirmar e buscar motoboy'}
            </Button>
          : !quoting && <Button size="lg" block onClick={() => goQuote()}>Tentar novamente</Button>)}
      </div>
    </Sheet>
  );
}
