import { useCallback, useEffect, useState } from 'react';
import { Circle, Pencil, Pentagon, Plus, Trash2, Undo2 } from 'lucide-react';
import { MapView, type MapMarker, type MapZone } from '@/components/map/MapView';
import { Alert, Button, Field, Input } from '@/components/ui';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl } from '@/lib/format';
import type { LatLng } from '@/lib/geo';

interface Zone extends MapZone {
  multiplier_bps: number;
  base_fare_cents: number | null;
  per_km_cents: number | null;
  dispatch_radius_initial_m: number | null;
  active: boolean;
}

const CENTER = { lat: -12.545, lng: -55.711 }; // Sorriso/MT
const COLORS = ['#FF5A00', '#16A34A', '#2563EB', '#9333EA', '#DC2626', '#CA8A04'];

/**
 * Desenhar dinâmicas no mapa: zonas (círculo/polígono) com multiplicador,
 * tarifa própria e raio de busca próprios. Vale na cotação quando a coleta
 * está dentro da área.
 */
export function DynamicsZones() {
  const [zones, setZones] = useState<Zone[]>([]);
  const [editing, setEditing] = useState<Zone | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [kind, setKind] = useState<'circle' | 'polygon'>('polygon');
  const [points, setPoints] = useState<LatLng[]>([]);
  const [center, setCenter] = useState<LatLng | null>(null);
  const [radius, setRadius] = useState(2000);
  const [form, setForm] = useState({ name: '', multiplier: '1', base: '', perKm: '', dispatchRadius: '', color: COLORS[0]!, active: true });
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    apiGet<{ zones: Zone[] }>('/admin/zones').then((r) => setZones(r.zones ?? []))
      .catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);
  useEffect(load, [load]);

  const reset = () => {
    setEditing(null); setDrawing(false); setPoints([]); setCenter(null); setRadius(2000);
    setForm({ name: '', multiplier: '1', base: '', perKm: '', dispatchRadius: '', color: COLORS[zones.length % COLORS.length]!, active: true });
  };
  const startNew = (k: 'circle' | 'polygon') => { reset(); setKind(k); setDrawing(true); };
  const startEdit = (z: Zone) => {
    setEditing(z); setDrawing(true); setKind(z.kind);
    setPoints(z.polygon ?? []);
    setCenter(z.center_lat != null && z.center_lng != null ? { lat: z.center_lat, lng: z.center_lng } : null);
    setRadius(z.radius_m ?? 2000);
    setForm({
      name: z.name ?? '', multiplier: String(z.multiplier_bps / 10000).replace('.', ','),
      base: z.base_fare_cents != null ? (z.base_fare_cents / 100).toFixed(2).replace('.', ',') : '',
      perKm: z.per_km_cents != null ? (z.per_km_cents / 100).toFixed(2).replace('.', ',') : '',
      dispatchRadius: z.dispatch_radius_initial_m != null ? String(z.dispatch_radius_initial_m) : '',
      color: z.color || COLORS[0]!, active: z.active,
    });
  };
  const onMapClick = (p: LatLng) => {
    if (!drawing) return;
    if (kind === 'circle') setCenter(p);
    else setPoints((pts) => [...pts, p]);
  };
  const num = (v: string) => Number(v.replace(',', '.'));
  const shapeOk = kind === 'circle' ? !!center : points.length >= 3;
  const save = async () => {
    if (!form.name.trim() || !shapeOk) return;
    setBusy(true); setMsg(null);
    const body = {
      name: form.name.trim(), kind,
      center_lat: kind === 'circle' ? center!.lat : null,
      center_lng: kind === 'circle' ? center!.lng : null,
      radius_m: kind === 'circle' ? radius : null,
      polygon: kind === 'polygon' ? points : [],
      multiplier_bps: Math.round(num(form.multiplier || '1') * 10000),
      base_fare_cents: form.base ? Math.round(num(form.base) * 100) : null,
      per_km_cents: form.perKm ? Math.round(num(form.perKm) * 100) : null,
      dispatch_radius_initial_m: form.dispatchRadius ? Number(form.dispatchRadius) : null,
      color: form.color, active: form.active,
    };
    try {
      if (editing) await apiPut(`/admin/zones/${editing.id}`, body);
      else await apiPost('/admin/zones', body);
      setMsg({ tone: 'green', text: `Zona "${body.name}" salva e já valendo para coletas dentro da área.` });
      reset(); load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const remove = async (z: Zone) => {
    if (!confirm(`Apagar a zona "${z.name}"? Coletas nela voltam à dinâmica geral.`)) return;
    try { await apiDelete(`/admin/zones/${z.id}`); if (editing?.id === z.id) reset(); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };

  const draft: MapZone | null = drawing && shapeOk ? {
    id: 'draft', name: form.name || 'Nova zona', kind, color: form.color,
    center_lat: center?.lat, center_lng: center?.lng, radius_m: radius, polygon: points,
    multiplier_bps: Math.round((num(form.multiplier || '1') || 1) * 10000),
  } : null;
  const markers: MapMarker[] = [
    ...(kind === 'polygon' ? points.map((p, i) => ({ id: `pt-${i}`, kind: 'dest' as const, position: p, label: String(i + 1) })) : []),
    ...(kind === 'circle' && center ? [{ id: 'center', kind: 'dest' as const, position: center, label: '◎' }] : []),
  ];

  return (
    <section className="card p-5">
      <h2 className="font-display text-lg font-extrabold">Dinâmicas no mapa</h2>
      <p className="mt-1 text-sm text-brand-muted">
        Desenhe uma área e configure a dinâmica dela. Quando a <b>coleta</b> estiver dentro da zona,
        a cotação usa o multiplicador/tarifa da zona e a busca pode começar com o raio dela.
        Em sobreposição, vale a zona menor.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => startNew('polygon')}><Pentagon className="h-4 w-4" /> Desenhar área</Button>
        <Button size="sm" variant="outline" onClick={() => startNew('circle')}><Circle className="h-4 w-4" /> Desenhar círculo</Button>
        {drawing && kind === 'polygon' && points.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => setPoints((p) => p.slice(0, -1))}><Undo2 className="h-4 w-4" /> Desfazer ponto</Button>
        )}
        {drawing && <Button size="sm" variant="outline" onClick={reset}>Cancelar</Button>}
      </div>
      {drawing && (
        <p className="mt-2 text-sm font-semibold text-brand-orange">
          {kind === 'polygon'
            ? `Toque no mapa para marcar os cantos da área (${points.length} ponto${points.length === 1 ? '' : 's'}${points.length < 3 ? ', mínimo 3' : ''}).`
            : center ? 'Centro marcado — ajuste o raio abaixo ou toque de novo para mover.' : 'Toque no mapa para marcar o centro do círculo.'}
        </p>
      )}

      <div className="mt-3 overflow-hidden rounded-3xl ring-1 ring-black/5">
        <MapView center={CENTER} zoom={13} markers={markers}
          zones={[...zones.filter((z) => z.id !== editing?.id), ...(draft ? [draft] : [])]}
          onMapClick={onMapClick} fit={false} className="h-[46dvh] min-h-[340px]" />
      </div>

      {drawing && (
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3">
          <Field label="Nome da zona"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ex.: Centro" /></Field>
          <Field label="Multiplicador do frete (×)"><Input inputMode="decimal" value={form.multiplier} onChange={(e) => setForm({ ...form, multiplier: e.target.value })} placeholder="1,5 = +50%" /></Field>
          {kind === 'circle' && (
            <Field label={`Raio da zona: ${(radius / 1000).toFixed(1).replace('.', ',')} km`}>
              <input type="range" min={200} max={20000} step={100} value={radius}
                onChange={(e) => setRadius(Number(e.target.value))} className="w-full accent-brand-orange" />
            </Field>
          )}
          <Field label="Tarifa mínima da zona (R$, opcional)"><Input inputMode="decimal" value={form.base} onChange={(e) => setForm({ ...form, base: e.target.value })} placeholder="Vazio = geral" /></Field>
          <Field label="Valor por km da zona (R$, opcional)"><Input inputMode="decimal" value={form.perKm} onChange={(e) => setForm({ ...form, perKm: e.target.value })} placeholder="Vazio = geral" /></Field>
          <Field label="Raio inicial de busca (m, opcional)"><Input inputMode="numeric" value={form.dispatchRadius} onChange={(e) => setForm({ ...form, dispatchRadius: e.target.value.replace(/\D/g, '') })} placeholder="Vazio = geral" /></Field>
          <Field label="Cor no mapa">
            <div className="flex gap-2 pt-1">
              {COLORS.map((c) => (
                <button key={c} type="button" aria-label={`Cor ${c}`} onClick={() => setForm({ ...form, color: c })}
                  className={`h-8 w-8 rounded-full ${form.color === c ? 'ring-2 ring-black ring-offset-2' : ''}`} style={{ background: c }} />
              ))}
            </div>
          </Field>
          <label className="flex items-center gap-2 pt-6 text-sm font-semibold">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="h-5 w-5 accent-brand-orange" />
            Zona ativa
          </label>
          <div className="col-span-2 md:col-span-3">
            <Button block size="lg" loading={busy} disabled={!form.name.trim() || !shapeOk} onClick={save}>
              <Plus className="h-5 w-5" /> {editing ? 'Salvar alterações da zona' : 'Salvar zona'}
            </Button>
          </div>
        </div>
      )}

      {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      <ul className="mt-4 divide-y divide-black/5">
        {zones.length === 0 && <li className="py-3 text-sm text-brand-muted">Nenhuma zona desenhada ainda — vale a dinâmica geral em toda a cidade.</li>}
        {zones.map((z) => (
          <li key={z.id} className="flex items-center gap-3 py-3">
            <span className="h-4 w-4 shrink-0 rounded" style={{ background: z.color || '#FF5A00' }} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{z.name} {!z.active && <span className="text-xs text-brand-muted">(desativada)</span>}</p>
              <p className="text-xs text-brand-muted">
                {z.kind === 'circle' ? `Círculo de ${((z.radius_m ?? 0) / 1000).toFixed(1).replace('.', ',')} km` : `Área desenhada (${z.polygon?.length ?? 0} pontos)`}
                {' · '}×{(z.multiplier_bps / 10000).toFixed(2).replace('.', ',')}
                {z.base_fare_cents != null && ` · mínima ${brl(z.base_fare_cents)}`}
                {z.per_km_cents != null && ` · ${brl(z.per_km_cents)}/km`}
                {z.dispatch_radius_initial_m != null && ` · busca ${z.dispatch_radius_initial_m} m`}
              </p>
            </div>
            <button type="button" aria-label={`Editar ${z.name}`} onClick={() => startEdit(z)} className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-bg"><Pencil className="h-4 w-4" /></button>
            <button type="button" aria-label={`Apagar ${z.name}`} onClick={() => remove(z)} className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-red-50 text-red-700"><Trash2 className="h-4 w-4" /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}
