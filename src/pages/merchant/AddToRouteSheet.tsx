import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Route, TriangleAlert, Wallet } from 'lucide-react';
import { Alert, Button, Chips, Field, Input, Sheet, Textarea } from '@/components/ui';
import { LocationPicker } from '@/components/map/LocationPicker';
import { apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, isValidPhone, km, maskPhone, onlyDigits } from '@/lib/format';
import type { LatLng } from '@/lib/geo';

type Category = 'food' | 'documents' | 'medicine' | 'small_parcel' | 'other';
type Size = 'small' | 'medium' | 'large';

interface SameRouteQuote {
  same_route: boolean;
  extra_m: number;
  allowed_extra_m: number;
  combined_distance_m: number;
  insertion?: 'before_anchor' | 'after_anchor';
  message?: string;
  quote?: { id: string; total_cents: number; distance_m: number };
}

/**
 * Adicionar entrega na mesma rota: o lojista informa o novo destino e o
 * sistema confere se ele fica na rota do entregador que já aceitou.
 * Mesma rota: preço pelo trecho adicional, entra na fila dele.
 * Fora da rota: recusa clara e oferece chamar outro motoboy.
 */
export default function AddToRouteSheet({ open, onClose, anchorId, anchorCode, storePoint, courierName, batchTotalCents }: {
  open: boolean; onClose: () => void; anchorId: string; anchorCode: string;
  storePoint: LatLng; courierName?: string | null; batchTotalCents?: number | null;
}) {
  const nav = useNavigate();
  const [dest, setDest] = useState({ name: '', phone: '', street: '', number: '', complement: '', district: '', reference: '' });
  const [point, setPoint] = useState<LatLng | null>(null);
  const [category, setCategory] = useState<Category>('food');
  const [size, setSize] = useState<Size>('small');
  const [orderNumber, setOrderNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [result, setResult] = useState<SameRouteQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const resetResult = () => { setResult(null); setErr(null); };

  const check = async () => {
    if (dest.name.trim().length < 2) { setErr('Informe o nome do destinatário.'); return; }
    if (!isValidPhone(dest.phone)) { setErr('Telefone do destinatário inválido.'); return; }
    if (!dest.street || !dest.number || !dest.district) { setErr('Informe rua, número e bairro do destino.'); return; }
    if (!point) { setErr('Marque o destino no mapa para conferir a rota.'); return; }
    setBusy(true); setErr(null); setResult(null);
    try {
      const r = await apiPost<SameRouteQuote>(`/deliveries/${anchorId}/add-to-route/quote`, { dropoff: point });
      setResult(r);
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };

  const confirm = async () => {
    if (!result?.same_route || !result.quote || !point) return;
    setBusy(true); setErr(null);
    try {
      const r = await apiPost<{ delivery_id: string; code: string; queue_position: number }>(
        `/deliveries/${anchorId}/add-to-route`, {
          quote_id: result.quote.id,
          recipient: { name: dest.name.trim(), phone: onlyDigits(dest.phone) },
          dropoff: {
            address: dest.street, number: dest.number,
            complement: dest.complement || undefined, district: dest.district,
            reference: dest.reference || undefined, lat: point.lat, lng: point.lng,
          },
          package: {
            category, size, notes: notes || undefined,
            order_number: orderNumber || undefined,
          },
        });
      onClose();
      nav(`/lojista/entregas/${r.delivery_id}`);
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };

  return (
    <Sheet open={open} onClose={onClose} title="Adicionar entrega nesta rota" full>
      <div className="space-y-4">
        <Alert>
          <span className="flex items-start gap-2">
            <Route className="mt-0.5 h-5 w-5 shrink-0 text-brand-orange" />
            <span>
              {courierName ? <><b>{courierName}</b> já aceitou a entrega <b>{anchorCode}</b>.</> : <>O entregador já aceitou a entrega <b>{anchorCode}</b>.</>}
              {' '}Se o novo destino ficar <b>na mesma rota</b>, ele leva junto: você paga só pelo
              trecho adicional (mínimo da tabela) e a entrega entra na fila dele, com os 30 minutos dela.
            </span>
          </span>
        </Alert>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Destinatário"><Input value={dest.name} onChange={(e) => { setDest({ ...dest, name: e.target.value }); resetResult(); }} /></Field>
          <Field label="Telefone"><Input inputMode="tel" value={dest.phone} onChange={(e) => { setDest({ ...dest, phone: maskPhone(e.target.value) }); resetResult(); }} /></Field>
        </div>
        <LocationPicker kind="dest" value={point} bias={storePoint}
          onChange={(pt) => { setPoint(pt); resetResult(); }}
          onPlace={(p) => setDest((d) => ({ ...d, street: p.street || d.street, number: p.number || d.number, district: p.district || d.district }))} />
        <div className="grid grid-cols-[1fr_100px] gap-3">
          <Field label="Rua"><Input value={dest.street} onChange={(e) => setDest({ ...dest, street: e.target.value })} /></Field>
          <Field label="Número"><Input value={dest.number} onChange={(e) => setDest({ ...dest, number: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Bairro"><Input value={dest.district} onChange={(e) => setDest({ ...dest, district: e.target.value })} /></Field>
          <Field label="Complemento"><Input value={dest.complement} onChange={(e) => setDest({ ...dest, complement: e.target.value })} /></Field>
        </div>
        <Field label="Ponto de referência"><Input value={dest.reference} onChange={(e) => setDest({ ...dest, reference: e.target.value })} /></Field>
        <Field label="Tipo de encomenda">
          <Chips value={category} onChange={setCategory} options={[
            { value: 'food', label: 'Alimentação' },
            { value: 'documents', label: 'Documentos' },
            { value: 'medicine', label: 'Medicamentos' },
            { value: 'small_parcel', label: 'Pequenos volumes' },
            { value: 'other', label: 'Outros' },
          ]} />
        </Field>
        <Field label="Tamanho">
          <Chips value={size} onChange={setSize} options={[
            { value: 'small', label: 'Pequeno' },
            { value: 'medium', label: 'Médio' },
            { value: 'large', label: 'Grande (cabe no baú)' },
          ]} />
        </Field>
        <Field label="Nº do pedido no seu sistema (opcional)"><Input value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} maxLength={60} /></Field>
        <Field label="Observações"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>

        {result && !result.same_route && (
          <Alert tone="red">
            <span className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" />
              <span>
                <b>Fora da rota atual.</b> Este destino acrescenta {km(result.extra_m)} ao trajeto
                (o limite para mesma rota aqui é {km(result.allowed_extra_m)}).
                Chame outro motoboy para esta entrega, sem mexer na que já está a caminho.
              </span>
            </span>
            <Button block size="lg" className="mt-3" onClick={() => { onClose(); nav('/lojista'); }}>
              Chamar outro motoboy
            </Button>
          </Alert>
        )}
        {result?.same_route && result.quote && (
          <div className="rounded-3xl bg-brand-black p-5 text-white">
            <p className="flex items-center gap-2 font-semibold text-emerald-300">
              <Route className="h-5 w-5" /> É a mesma rota!
            </p>
            <p className="mt-2 text-sm text-white/70">
              Trecho adicional de apenas {km(result.extra_m)} — a entrega entra
              {result.insertion === 'before_anchor' ? ' antes da atual' : ' depois da atual'} na fila do entregador.
              Preço pelo trecho adicional, reservado dos seus créditos. O lote inteiro é debitado uma única vez, ao confirmar a última entrega.
            </p>
            <div className="mt-3 flex items-end justify-between">
              <span className="flex items-center gap-2 text-sm text-white/60"><Wallet className="h-4 w-4" /> Valor desta entrega</span>
              <span className="font-display text-3xl font-extrabold">{brl(result.quote.total_cents)}</span>
            </div>
            {batchTotalCents != null && (
              <div className="mt-2 flex items-end justify-between border-t border-white/10 pt-3">
                <span className="text-sm text-white/60">Novo total do lote ({brl(batchTotalCents)} + {brl(result.quote.total_cents)})</span>
                <span className="font-display text-2xl font-extrabold text-brand-orange">{brl(batchTotalCents + result.quote.total_cents)}</span>
              </div>
            )}
          </div>
        )}
        {err && <Alert tone="red">{err}</Alert>}

        <div className="sticky bottom-0 flex flex-wrap gap-3 bg-white pb-1 pt-2">
          {result?.same_route && result.quote
            ? <Button size="lg" block loading={busy} onClick={confirm}>
                Confirmar e adicionar na rota · {brl(result.quote.total_cents)}
              </Button>
            : <Button size="lg" block loading={busy} onClick={check}>
                Verificar se é a mesma rota
              </Button>}
        </div>
      </div>
    </Sheet>
  );
}
