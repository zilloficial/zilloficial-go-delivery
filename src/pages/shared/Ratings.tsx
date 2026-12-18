import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { Alert, Button, Card, Field, Textarea } from '@/components/ui';
import { apiGet, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/cn';

export function Stars({ value, onChange, size = 'h-9 w-9' }: {
  value: number; onChange?: (n: number) => void; size?: string;
}) {
  return (
    <div className="flex gap-1" role={onChange ? 'radiogroup' : undefined} aria-label={`${value} de 5 estrelas`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const star = (
          <Star className={cn(size, n <= value ? 'fill-brand-orange text-brand-orange' : 'text-black/20')} />
        );
        return onChange ? (
          <button key={n} type="button" role="radio" aria-checked={value === n}
            aria-label={`${n} estrela${n > 1 ? 's' : ''}`}
            className="grid min-h-11 min-w-11 place-items-center" onClick={() => onChange(n)}>
            {star}
          </button>
        ) : <span key={n}>{star}</span>;
      })}
    </div>
  );
}

interface SavedRating { stars: number; comment: string | null; updated_at: string }

/** Avaliar o app/empresa: uma avaliação editável, vai só para a equipe GOLEVA. */
export function AppRatingCard() {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [saved, setSaved] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<{ rating: SavedRating | null }>('/app-rating')
      .then((r) => {
        if (r.rating) { setStars(r.rating.stars); setComment(r.rating.comment ?? ''); setSaved(true); }
      })
      .catch(() => undefined);
  }, []);

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await apiPut('/app-rating', { stars, comment: comment.trim() || undefined });
      setSaved(true);
      setMsg({ tone: 'green', text: 'Obrigado! Sua avaliação chegou para a equipe GOLEVA.' });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <div id="avaliar-app"><Card className="space-y-3">
      <div>
        <h2 className="font-display text-lg font-extrabold">Avaliar a GOLEVA</h2>
        <p className="text-sm text-brand-muted">
          Como está sua experiência com o aplicativo e a empresa? Vai direto para a equipe GOLEVA,
          ninguém mais vê. Você pode mudar quando quiser.
        </p>
      </div>
      <Stars value={stars} onChange={setStars} />
      <Field label="Comentário (opcional)">
        <Textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000}
          placeholder="Conte o que está bom e o que pode melhorar" />
      </Field>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Button block loading={busy} disabled={stars === 0} onClick={save}>
        {saved ? 'Atualizar avaliação' : 'Enviar avaliação'}
      </Button>
    </Card></div>
  );
}

/**
 * Avaliação mútua pós-entrega: lojista avalia motoboy, motoboy avalia lojista.
 * Só a equipe GOLEVA vê quem avaliou e o comentário; o avaliado vê só a média dele.
 * Definitiva (pedido do dono 2026-12-17): enviou, o formulário some e não
 * dá para apagar nem mudar — reabrir a entrega não traz a avaliação de volta.
 */
export function DeliveryRatingCard({ deliveryId, targetLabel, dark }: {
  deliveryId: string; targetLabel: string; dark?: boolean;
}) {
  const [canRate, setCanRate] = useState<boolean | null>(null);
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [justSent, setJustSent] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<{ can_rate: boolean; already_rated?: boolean; rating: SavedRating | null }>(
      `/deliveries/${deliveryId}/rating`)
      .then((r) => {
        // Já avaliou: nada de formulário de volta, nem a nota enviada.
        setCanRate(r.can_rate && !r.already_rated && !r.rating);
      })
      .catch(() => setCanRate(false));
  }, [deliveryId]);

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await apiPut(`/deliveries/${deliveryId}/rating`, { stars, comment: comment.trim() || undefined });
      setJustSent(true);
      setCanRate(false);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  if (justSent) {
    const thanks = (
      <p className={cn('text-sm font-semibold', dark ? 'text-white/80' : 'text-brand-muted')}>
        Obrigado pela avaliação!
      </p>
    );
    return dark
      ? <div className="mt-6 w-full max-w-sm rounded-3xl bg-white/5 p-4">{thanks}</div>
      : <Card className="mt-4">{thanks}</Card>;
  }
  if (!canRate) return null;

  const inner = (
    <div className="space-y-3 text-left">
      <div>
        <h2 className={cn('font-display text-lg font-extrabold', dark && 'text-white')}>
          Avaliar {targetLabel}
        </h2>
        <p className={cn('text-sm', dark ? 'text-white/60' : 'text-brand-muted')}>
          Só a equipe GOLEVA vê sua avaliação e comentário. Depois de enviar, não dá para apagar ou mudar.
        </p>
      </div>
      <Stars value={stars} onChange={setStars} />
      <Textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000}
        placeholder="Comentário (opcional)" aria-label="Comentário da avaliação" />
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Button block loading={busy} disabled={stars === 0} onClick={save}>
        Enviar avaliação
      </Button>
    </div>
  );
  return dark
    ? <div className="mt-6 w-full max-w-sm rounded-3xl bg-white/5 p-4">{inner}</div>
    : <Card className="mt-4">{inner}</Card>;
}
