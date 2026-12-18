import { useState } from 'react';
import { Crosshair } from 'lucide-react';
import { MapView } from './MapView';
import { AddressSearch, type PlaceResult } from './AddressSearch';
import { getCurrentPosition, type LatLng } from '@/lib/geo';
import type { MarkerKind } from './MapView';

/** Busca de endereço + mapa com marcador arrastável para ajuste fino. */
export function LocationPicker({ value, onChange, onPlace, kind = 'store', bias }: {
  value: LatLng | null; onChange: (p: LatLng) => void; onPlace?: (p: PlaceResult) => void; kind?: MarkerKind; bias?: LatLng | null;
}) {
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const useMyLocation = async () => {
    setLocating(true); setGeoError(null);
    try {
      const p = await getCurrentPosition();
      onChange({ lat: p.coords.latitude, lng: p.coords.longitude });
    } catch (e) { setGeoError((e as Error).message); }
    setLocating(false);
  };
  return (
    <div className="space-y-3">
      <AddressSearch bias={bias ?? value} onSelect={(p) => { onChange(p.location); onPlace?.(p); }} />
      <div className="relative">
        <MapView key={value ? 'has' : 'none'} center={value ?? bias ?? { lat: -15.78, lng: -47.93 }} zoom={value ? 17 : 4}
          className="h-64 shrink-0 touch-none rounded-3xl md:h-80" fit={false}
          onMapClick={onChange}
          markers={value ? [{ id: 'p', position: value, kind, draggable: true, onDragEnd: onChange }] : []} />
        <button type="button" onClick={useMyLocation} disabled={locating}
          className="glass absolute bottom-12 right-3 z-10 flex min-h-[44px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold shadow-soft">
          <Crosshair className="h-4 w-4 text-brand-orange" />{locating ? 'Localizando…' : 'Usar minha localização'}
        </button>
      </div>
      <p className="text-xs text-brand-muted">{geoError ?? (value
        ? 'Toque no mapa ou arraste o marcador para ajustar o ponto exato.'
        : 'Busque o endereço, use sua localização ou toque no mapa para marcar o ponto.')}</p>
    </div>
  );
}
