import { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, Heart, MessageCircle, Star, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Card, Chips, Skeleton, Textarea } from '@/components/ui';
import { apiDelete, apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { Stars } from '@/pages/shared/Ratings';

type Tab = 'app' | 'courier' | 'merchant' | 'mutual';

interface AppRating {
  stars: number; comment: string | null; role: 'merchant' | 'courier';
  updated_at: string; author_name: string;
}
interface Summary { average: number | null; count: number }
interface Post {
  id: string; audience: 'merchant' | 'courier'; title: string; body: string;
  hidden_at: string | null; created_at: string; author_name: string;
  likes: number; comments: number;
}
interface MutualRating {
  id: string; stars: number; comment: string | null; rater_role: 'merchant' | 'courier';
  updated_at: string; delivery_code: string; rater_name: string; ratee_name: string;
}
interface PersonAverage { role: string; name: string; average: number; count: number }

const fmtWhen = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});
const fmtAvg = (s?: Summary) => (s && s.average !== null ? `${s.average.toFixed(1)} ★ (${s.count})` : 'sem avaliações');

/**
 * Comunidade e avaliações no Admin: avaliação do app/empresa (média e
 * comentários, filtro por papel), moderação dos dois murais (ocultar,
 * excluir, responder como GO) e avaliações mútuas entre lojista e motoboy.
 */
export default function AdminCommunity() {
  const [tab, setTab] = useState<Tab>('app');
  const [err, setErr] = useState<string | null>(null);
  const [summary, setSummary] = useState<Record<string, Summary> | null>(null);
  const [appRatings, setAppRatings] = useState<AppRating[] | null>(null);
  const [roleFilter, setRoleFilter] = useState<'all' | 'merchant' | 'courier'>('all');
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [mutual, setMutual] = useState<MutualRating[] | null>(null);
  const [people, setPeople] = useState<PersonAverage[]>([]);
  const [replyDraft, setReplyDraft] = useState<Record<string, string>>({});

  const loadApp = useCallback(async () => {
    const q = roleFilter === 'all' ? '' : `?role=${roleFilter}`;
    const r = await apiGet<{ summary: Record<string, Summary>; ratings: AppRating[] }>(`/admin/app-ratings${q}`);
    setSummary(r.summary); setAppRatings(r.ratings);
  }, [roleFilter]);
  const loadPosts = useCallback(async (audience: 'merchant' | 'courier') => {
    const r = await apiGet<{ posts: Post[] }>(`/admin/community/posts?audience=${audience}`);
    setPosts(r.posts);
  }, []);
  const loadMutual = useCallback(async () => {
    const r = await apiGet<{ ratings: MutualRating[]; people: PersonAverage[] }>('/admin/delivery-ratings');
    setMutual(r.ratings); setPeople(r.people);
  }, []);

  useEffect(() => {
    setErr(null);
    const run = tab === 'app' ? loadApp()
      : tab === 'mutual' ? loadMutual()
      : loadPosts(tab);
    run.catch((e) => setErr(errorMessage(e)));
  }, [tab, loadApp, loadMutual, loadPosts]);

  const moderate = async (post: Post, action: 'hide' | 'delete') => {
    setErr(null);
    try {
      if (action === 'delete') await apiDelete(`/admin/community/posts/${post.id}`);
      else await apiPost(`/admin/community/posts/${post.id}/hide`, { hidden: !post.hidden_at });
      await loadPosts(post.audience);
    } catch (e) { setErr(errorMessage(e)); }
  };

  const reply = async (post: Post) => {
    const body = (replyDraft[post.id] ?? '').trim();
    if (!body) return;
    setErr(null);
    try {
      await apiPost(`/admin/community/posts/${post.id}/reply`, { body });
      setReplyDraft((d) => ({ ...d, [post.id]: '' }));
      await loadPosts(post.audience);
    } catch (e) { setErr(errorMessage(e)); }
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div>
        <h1 className="font-display text-2xl font-extrabold">Comunidade e avaliações</h1>
        <p className="text-sm text-brand-muted">
          Avaliação do app, murais exclusivos por papel e avaliações entre lojista e motoboy.
        </p>
      </div>
      <Chips value={tab} onChange={setTab} options={[
        { value: 'app', label: 'Avaliações do app' },
        { value: 'courier', label: 'Comunidade motoboys' },
        { value: 'merchant', label: 'Comunidade lojistas' },
        { value: 'mutual', label: 'Lojista × motoboy' },
      ]} />
      {err && <Alert tone="red">{err}</Alert>}

      {tab === 'app' && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Card><p className="text-xs font-bold uppercase text-brand-muted">Média geral</p>
              <p className="mt-1 font-display text-2xl font-extrabold">{fmtAvg(summary?.all)}</p></Card>
            <Card><p className="text-xs font-bold uppercase text-brand-muted">Motoboys</p>
              <p className="mt-1 font-display text-2xl font-extrabold">{fmtAvg(summary?.courier)}</p></Card>
            <Card><p className="text-xs font-bold uppercase text-brand-muted">Lojistas</p>
              <p className="mt-1 font-display text-2xl font-extrabold">{fmtAvg(summary?.merchant)}</p></Card>
          </div>
          <Chips value={roleFilter} onChange={setRoleFilter} options={[
            { value: 'all', label: 'Todos' },
            { value: 'courier', label: 'Motoboys' },
            { value: 'merchant', label: 'Lojistas' },
          ]} />
          {appRatings === null && <Skeleton className="h-32" />}
          {appRatings?.length === 0 && <Card><p className="text-sm text-brand-muted">Nenhuma avaliação ainda.</p></Card>}
          {appRatings?.map((r, i) => (
            <Card key={i} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Stars value={r.stars} size="h-5 w-5" />
                <span className="font-semibold">{r.author_name}</span>
                <Badge tone="orange">{r.role === 'merchant' ? 'Lojista' : 'Motoboy'}</Badge>
                <span className="text-xs text-brand-muted">{fmtWhen(r.updated_at)}</span>
              </div>
              {r.comment && <p className="whitespace-pre-wrap text-sm">{r.comment}</p>}
            </Card>
          ))}
        </>
      )}

      {(tab === 'courier' || tab === 'merchant') && (
        <>
          {posts === null && <Skeleton className="h-32" />}
          {posts?.length === 0 && <Card><p className="text-sm text-brand-muted">Nenhuma sugestão neste mural ainda.</p></Card>}
          {posts?.map((post) => (
            <Card key={post.id} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display font-extrabold">{post.title}</h3>
                {post.hidden_at && <Badge tone="red">Oculta</Badge>}
                <span className="text-xs text-brand-muted">{post.author_name} · {fmtWhen(post.created_at)}</span>
              </div>
              <p className="whitespace-pre-wrap text-sm">{post.body}</p>
              <p className="flex items-center gap-3 text-xs text-brand-muted">
                <span className="flex items-center gap-1"><Heart className="h-3.5 w-3.5" /> {post.likes} apoios</span>
                <span className="flex items-center gap-1"><MessageCircle className="h-3.5 w-3.5" /> {post.comments} comentários</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => void moderate(post, 'hide')}>
                  {post.hidden_at ? <><Eye className="h-4 w-4" /> Mostrar</> : <><EyeOff className="h-4 w-4" /> Ocultar</>}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void moderate(post, 'delete')}>
                  <Trash2 className="h-4 w-4" /> Excluir
                </Button>
              </div>
              <div className="flex items-end gap-2">
                <Textarea value={replyDraft[post.id] ?? ''} maxLength={1000}
                  onChange={(e) => setReplyDraft((d) => ({ ...d, [post.id]: e.target.value }))}
                  placeholder="Responder como Equipe GOLEVA…" aria-label="Resposta da equipe GOLEVA" className="flex-1" />
                <Button disabled={!(replyDraft[post.id] ?? '').trim()} onClick={() => void reply(post)}>
                  Responder
                </Button>
              </div>
            </Card>
          ))}
        </>
      )}

      {tab === 'mutual' && (
        <>
          <Card>
            <h2 className="mb-2 font-display font-extrabold">Médias por pessoa (pior primeiro)</h2>
            {people.length === 0 && <p className="text-sm text-brand-muted">Nenhuma avaliação mútua ainda.</p>}
            <ul className="divide-y divide-black/5">
              {people.map((p, i) => (
                <li key={i} className="flex items-center gap-2 py-2 text-sm">
                  <Star className="h-4 w-4 fill-brand-orange text-brand-orange" />
                  <span className="font-bold">{p.average.toFixed(1)}</span>
                  <span className="flex-1">{p.name}</span>
                  <Badge tone="gray">{p.role === 'merchant' ? 'Lojista' : 'Motoboy'}</Badge>
                  <span className="text-brand-muted">{p.count} avaliações</span>
                </li>
              ))}
            </ul>
          </Card>
          {mutual === null && <Skeleton className="h-32" />}
          {mutual?.map((r) => (
            <Card key={r.id} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Stars value={r.stars} size="h-5 w-5" />
                <span className="text-sm">
                  <b>{r.rater_name}</b> ({r.rater_role === 'merchant' ? 'lojista' : 'motoboy'})
                  {' '}avaliou <b>{r.ratee_name}</b>
                </span>
                <Badge tone="gray">{r.delivery_code}</Badge>
                <span className="text-xs text-brand-muted">{fmtWhen(r.updated_at)}</span>
              </div>
              {r.comment && <p className="whitespace-pre-wrap text-sm">{r.comment}</p>}
            </Card>
          ))}
        </>
      )}
    </div>
  );
}
