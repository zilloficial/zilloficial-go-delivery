import { useEffect, useRef, useState } from 'react';
import { MapPin, Search } from 'lucide-react';
import type { LatLng } from '@/lib/geo';

export interface PlaceResult {
  formatted: string; street: string; number: string; district: string; city: string; state: string; cep: string; location: LatLng;
}

interface NominatimItem {
  display_name: string; lat: string; lon: string;
  address?: Record<string, string | undefined>;
}

const UF: Record<string, string> = {
  Acre: 'AC', Alagoas: 'AL', Amapá: 'AP', Amazonas: 'AM', Bahia: 'BA', Ceará: 'CE', 'Distrito Federal': 'DF',
  'Espírito Santo': 'ES', Goiás: 'GO', Maranhão: 'MA', 'Mato Grosso': 'MT', 'Mato Grosso do Sul': 'MS',
  'Minas Gerais': 'MG', Pará: 'PA', Paraíba: 'PB', Paraná: 'PR', Pernambuco: 'PE', Piauí: 'PI',
  'Rio de Janeiro': 'RJ', 'Rio Grande do Norte': 'RN', 'Rio Grande do Sul': 'RS', Rondônia: 'RO', Roraima: 'RR',
  'Santa Catarina': 'SC', 'São Paulo': 'SP', Sergipe: 'SE', Tocantins: 'TO',
};

/** Busca de endereços via Nominatim (OpenStreetMap), sem chave. */
export function AddressSearch({ onSelect, bias, placeholder = 'Buscar endereço' }: { onSelect: (p: PlaceResult) => void; bias?: LatLng | null; placeholder?: string }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<NominatimItem[]>([]);
  const [open, setOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (q.trim().length < 3) { setItems([]); return; }
    const t = setTimeout(async () => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const params = new URLSearchParams({
        format: 'jsonv2', addressdetails: '1', countrycodes: 'br', limit: '6', 'accept-language': 'pt-BR', q: q.trim(),
      });
      if (bias) {
        const d = 0.35;
        params.set('viewbox', `${bias.lng - d},${bias.lat + d},${bias.lng + d},${bias.lat - d}`);
      }
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { signal: ctrl.signal });
        if (!res.ok) { setItems([]); return; }
        const data = (await res.json()) as NominatimItem[];
        setItems(Array.isArray(data) ? data : []);
        setOpen(true);
      } catch { /* busca cancelada ou rede fora: mantém preenchimento manual/CEP */ }
    }, 450);
    return () => clearTimeout(t);
  }, [q, bias]);

  const pick = (s: NominatimItem) => {
    const a = s.address ?? {};
    onSelect({
      formatted: s.display_name,
      street: a.road ?? a.pedestrian ?? '',
      number: a.house_number ?? '',
      district: a.suburb ?? a.neighbourhood ?? a.city_district ?? '',
      city: a.city ?? a.town ?? a.municipality ?? a.village ?? '',
      state: a.state ? (UF[a.state] ?? a.state) : '',
      cep: (a.postcode ?? '').replace(/\D/g, ''),
      location: { lat: Number(s.lat), lng: Number(s.lon) },
    });
    setQ(s.display_name);
    setOpen(false);
  };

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
                <span className="font-medium">{s.display_name.split(',').slice(0, 2).join(',')}</span>
                <span className="block text-xs text-brand-muted">{s.display_name.split(',').slice(2).join(',').trim()}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Endereço aproximado de um ponto tocado no mapa (Nominatim reverso). */
export async function reverseGeocode(p: LatLng): Promise<PlaceResult | null> {
  try {
    const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', 'accept-language': 'pt-BR', lat: String(p.lat), lon: String(p.lng), zoom: '18' });
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`);
    if (!res.ok) return null;
    const s = (await res.json()) as NominatimItem;
    if (!s?.display_name) return null;
    const a = s.address ?? {};
    return {
      formatted: s.display_name,
      street: a.road ?? a.pedestrian ?? '',
      number: a.house_number ?? '',
      district: a.suburb ?? a.neighbourhood ?? a.city_district ?? '',
      city: a.city ?? a.town ?? a.municipality ?? a.village ?? '',
      state: a.state ? (UF[a.state] ?? a.state) : '',
      cep: (a.postcode ?? '').replace(/\D/g, ''),
      location: p,
    };
  } catch { return null; }
}
