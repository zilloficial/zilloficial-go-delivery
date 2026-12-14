/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { MapPin, Search } from 'lucide-react';
import { mapsKey } from '@/hooks/useCapabilities';
import type { LatLng } from '@/lib/geo';

export interface PlaceResult {
  formatted: string; street: string; number: string; district: string; city: string; state: string; cep: string; location: LatLng;
}

function component(comps: any[], type: string, short = false): string {
  const c = comps?.find((x: any) => x.types?.includes(type));
  return c ? (short ? c.shortText : c.longText) ?? '' : '';
}

/** Autocomplete de endereços com a Places API (New): AutocompleteSuggestion + Place.fetchFields */
export function AddressSearch({ onSelect, bias, placeholder = 'Buscar endereço' }: { onSelect: (p: PlaceResult) => void; bias?: LatLng | null; placeholder?: string }) {
  const places = useMapsLibrary('places') as any;
  const [q, setQ] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const token = useRef<any>(null);

  useEffect(() => {
    if (!places || q.trim().length < 3) { setItems([]); return; }
    const t = setTimeout(async () => {
      token.current ??= new places.AutocompleteSessionToken();
      const req: any = { input: q, sessionToken: token.current, includedRegionCodes: ['br'], language: 'pt-BR' };
      if (bias) req.locationBias = { center: bias, radius: 30000 };
      try {
        const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
        setItems(suggestions.filter((s: any) => s.placePrediction));
        setOpen(true);
      } catch { setItems([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, places, bias]);

  const pick = async (s: any) => {
    const place = s.placePrediction.toPlace();
    await place.fetchFields({ fields: ['location', 'addressComponents', 'formattedAddress'] });
    token.current = null;
    const comps = place.addressComponents ?? [];
    onSelect({
      formatted: place.formattedAddress ?? '',
      street: component(comps, 'route'),
      number: component(comps, 'street_number'),
      district: component(comps, 'sublocality_level_1') || component(comps, 'sublocality') || component(comps, 'neighborhood'),
      city: component(comps, 'administrative_area_level_2') || component(comps, 'locality'),
      state: component(comps, 'administrative_area_level_1', true),
      cep: component(comps, 'postal_code').replace(/\D/g, ''),
      location: { lat: place.location.lat(), lng: place.location.lng() },
    });
    setQ(place.formattedAddress ?? '');
    setOpen(false);
  };

  if (!mapsKey) {
    return <p className="rounded-2xl bg-brand-bg p-3 text-xs text-brand-muted">Busca de endereço indisponível: configure VITE_GOOGLE_MAPS_API_KEY. Preencha pelo CEP.</p>;
  }
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-4 top-3.5 h-5 w-5 text-brand-muted" />
      <input className="input pl-11" value={q} placeholder={placeholder} onChange={(e) => setQ(e.target.value)} onFocus={() => items.length && setOpen(true)} />
      {open && items.length > 0 && (
        <div className="absolute z-30 mt-2 w-full overflow-hidden rounded-2xl border border-black/5 bg-white shadow-soft">
          {items.slice(0, 5).map((s, i) => (
            <button type="button" key={i} onClick={() => pick(s)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-brand-bg">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-brand-orange" />
              <span className="text-sm">
                <span className="font-medium">{s.placePrediction.mainText?.text ?? s.placePrediction.text?.text}</span>
                <span className="block text-xs text-brand-muted">{s.placePrediction.secondaryText?.text}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
