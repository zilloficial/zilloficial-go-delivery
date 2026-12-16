import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Clock, MapPin, Package, Radar, Route } from 'lucide-react';
import { EmptyState } from '@/components/brand';
import { Alert, Button, Skeleton } from '@/components/ui';
import { apiGet, apiPost, subscribeEvents, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, CATEGORY_LABEL, km, minutes } from '@/lib/format';
import {
  acceptErrorRemoves, PENDING_POLL_MS, removePending, waitingLabel, type PendingDelivery,
} from '@/lib/pending';

/**
 * Aba Pendentes: corridas aguardando aceite que este motoboy pode aceitar.
 * A oferta com timer aparece na tela inicial; vencido o timer, a corrida
 * continua aqui até alguém aceitar, o lojista cancelar ou a busca expirar.
 * Atualiza a cada 3 s (e na hora via tempo real), para a corrida nova
 * aparecer em poucos segundos e a aceita/cancelada sumir rápido.
 */
export function PendingDeliveries({ online, onCountChange }: {
  online: boolean;
  onCountChange?: (count: number) => void;
}) {
  const nav = useNavigate();
  const [rows, setRows] = useState<PendingDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const countRef = useRef(onCountChange);
  countRef.current = onCountChange;

  const load = useCallback(async () => {
    try {
      const data = await apiGet<unknown>('/courier/pending-deliveries');
      const list = unwrapList<PendingDelivery>(data, 'pending');
      setRows(list);
      countRef.current?.(list.length);
    } catch { /* mantém a lista atual; próximo ciclo tenta de novo */ }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, PENDING_POLL_MS);
    const off = subscribeEvents((event) => {
      if (event.type === 'offer.created' || event.type === 'offer.updated' || event.type === 'delivery.updated') load();
    });
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); off(); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  // Relógio do "aguardando há Xs" (1 s, só redesenha o texto).
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const accept = async (p: PendingDelivery) => {
    setBusyId(p.delivery_id); setMsg(null);
    try {
      const r = await apiPost<{ delivery_id: string }>(`/courier/pending-deliveries/${p.delivery_id}/accept`);
      setRows((list) => removePending(list, p.delivery_id));
      nav(`/entregador/entrega/${r.delivery_id}`);
    } catch (e) {
      const code = (e as { code?: string })?.code;
      // Já aceita por outro / cancelada: avisa claro e sai da lista dele.
      setMsg(code === 'already_taken' ? 'Já aceita por outro entregador.' : errorMessage(e));
      if (acceptErrorRemoves(code)) {
        setRows((list) => {
          const next = removePending(list, p.delivery_id);
          countRef.current?.(next.length);
          return next;
        });
      }
      load();
    }
    setBusyId(null);
  };

  if (loading) return <Skeleton className="h-40" />;

  return (
    <div>
      {msg && (
        <div className="mb-3"><Alert tone="orange" icon={<AlertTriangle className="h-4 w-4" />}>{msg}</Alert></div>
      )}
      {rows.length === 0 ? (
        <div className="card">
          <EmptyState
            title={online ? 'Nenhuma corrida pendente' : 'Você está offline'}
            text={online
              ? 'Quando um lojista solicitar, a corrida aparece aqui em poucos segundos e fica até ser aceita.'
              : 'Fique online na tela inicial para receber e aceitar corridas.'}
          />
        </div>
      ) : (
        <div className="space-y-3 md:grid md:grid-cols-2 md:gap-3 md:space-y-0">
          {rows.map((p) => (
            <article key={p.delivery_id} className="card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-display text-3xl font-extrabold tracking-tight">{brl(p.payout_cents)}</p>
                  <p className="text-xs font-medium text-brand-muted">Você recebe · 100% do frete</p>
                </div>
                <span className="flex items-center gap-1.5 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-bold text-brand-orange">
                  <Radar className="h-3.5 w-3.5" />{waitingLabel(p.waiting_since)}
                </span>
              </div>
              <div className="mt-3 space-y-1.5 text-sm">
                <p className="flex items-start gap-2">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-brand-orange" />
                  <span><b>{p.merchant_name}</b> · {p.pickup_address} · a {km(p.distance_to_pickup_m)} de você</span>
                </p>
                <p className="flex items-start gap-2">
                  <Route className="mt-0.5 h-4 w-4 shrink-0 text-brand-orange" />
                  <span>
                    Destino: {p.dropoff_address ? `${p.dropoff_address}${p.dropoff_number ? `, ${p.dropoff_number}` : ''} · ` : ''}
                    {p.dropoff_district} · percurso de {km(p.trip_distance_m)} · {minutes(p.trip_duration_s)}
                    {(p.stops_count ?? 1) > 1 ? ` · ${p.stops_count} paradas` : ''}
                  </span>
                </p>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
                <span className="flex items-center gap-1.5 rounded-full bg-brand-bg px-3 py-1.5">
                  <Package className="h-3.5 w-3.5 text-brand-orange" />{CATEGORY_LABEL[p.package_category] ?? p.package_category}
                </span>
                <span className="flex items-center gap-1.5 rounded-full bg-brand-bg px-3 py-1.5">
                  <Clock className="h-3.5 w-3.5 text-brand-orange" />Total {km(p.distance_to_pickup_m + p.trip_distance_m)}
                </span>
              </div>
              <Button size="lg" block className="mt-4 h-12 rounded-3xl text-base"
                loading={busyId === p.delivery_id} disabled={busyId !== null && busyId !== p.delivery_id}
                onClick={() => accept(p)}>
                Aceitar corrida
              </Button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
