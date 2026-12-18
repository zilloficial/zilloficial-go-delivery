import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Heart, MessageCircle, Send, Trash2, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BottomNav, courierAction, courierNav, Page, PageHeader } from '@/components/layout';
import { Alert, Badge, Button, Card, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { apiDelete, apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/cn';
import { AppRatingCard } from './Ratings';

interface Post {
  id: string; title: string; body: string; created_at: string;
  author_name: string; mine: boolean; likes: number; liked: boolean; comments: number;
}
interface PostComment {
  id: string; body: string; is_go: boolean; created_at: string;
  author_name: string; mine: boolean;
}

const fmtWhen = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

/**
 * Comunidade exclusiva por papel: lojista só vê lojistas, motoboy só vê
 * motoboys (trava no servidor). Mural de ideias/sugestões com apoio e
 * comentários; a equipe GOLEVA pode responder como "Equipe GOLEVA".
 */
export default function Community({ role }: { role: 'merchant' | 'courier' }) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, PostComment[]>>({});
  const [draft, setDraft] = useState('');

  const audienceLabel = role === 'merchant' ? 'só lojistas' : 'só motoboys';
  const backTo = role === 'merchant' ? '/lojista/perfil' : '/entregador/perfil';

  const load = useCallback(async () => {
    try {
      const r = await apiGet<{ posts: Post[] }>('/community/posts');
      setPosts(r.posts);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); setPosts([]); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (window.location.hash === '#avaliar-app') {
      document.getElementById('avaliar-app')?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [posts]);

  const publish = async () => {
    setBusy(true); setMsg(null);
    try {
      await apiPost('/community/posts', { title: title.trim(), body: body.trim() });
      setTitle(''); setBody('');
      setMsg({ tone: 'green', text: 'Sugestão publicada na comunidade.' });
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  const toggleLike = async (post: Post) => {
    try {
      const r = await apiPost<{ liked: boolean; likes: number }>(`/community/posts/${post.id}/like`);
      setPosts((list) => list?.map((p) => (p.id === post.id ? { ...p, liked: r.liked, likes: r.likes } : p)) ?? list);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };

  const toggleComments = async (post: Post) => {
    if (openId === post.id) { setOpenId(null); return; }
    setOpenId(post.id);
    if (!comments[post.id]) {
      try {
        const r = await apiGet<{ comments: PostComment[] }>(`/community/posts/${post.id}/comments`);
        setComments((c) => ({ ...c, [post.id]: r.comments }));
      } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    }
  };

  const sendComment = async (post: Post) => {
    if (!draft.trim()) return;
    try {
      await apiPost(`/community/posts/${post.id}/comments`, { body: draft.trim() });
      setDraft('');
      const r = await apiGet<{ comments: PostComment[] }>(`/community/posts/${post.id}/comments`);
      setComments((c) => ({ ...c, [post.id]: r.comments }));
      setPosts((list) => list?.map((p) => (p.id === post.id ? { ...p, comments: r.comments.length } : p)) ?? list);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };

  const remove = async (post: Post) => {
    try {
      await apiDelete(`/community/posts/${post.id}`);
      setPosts((list) => list?.filter((p) => p.id !== post.id) ?? list);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };

  return (
    <div className="min-h-dvh bg-white">
      <PageHeader
        title="Comunidade"
        subtitle={`Ideias e sugestões de melhoria — ${audienceLabel}`}
        right={(
          <Link to={backTo} aria-label="Voltar ao perfil"
            className="grid h-11 w-11 place-items-center rounded-2xl bg-brand-bg">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        )}
      />
      <Page className="space-y-4 pt-2">
        <Alert tone="orange" icon={<Users className="h-4 w-4" />}>
          Este espaço é exclusivo: aqui só {role === 'merchant' ? 'lojistas' : 'motoboys'} veem
          e participam. A equipe GOLEVA acompanha e pode responder.
        </Alert>

        <Card className="space-y-3">
          <h2 className="font-display text-lg font-extrabold">Nova sugestão</h2>
          <Field label="Título">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120}
              placeholder="Ex.: Botão de rota mais rápido" />
          </Field>
          <Field label="Sua ideia">
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000}
              placeholder="Conte a ideia e como ela ajuda no dia a dia" />
          </Field>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Button block loading={busy} disabled={title.trim().length < 3 || body.trim().length < 3}
            onClick={publish}>
            <Send className="h-4 w-4" /> Publicar na comunidade
          </Button>
        </Card>

        {posts === null && <Skeleton className="h-40" />}
        {posts?.length === 0 && (
          <Card><p className="text-sm text-brand-muted">
            Ainda não há sugestões aqui. Seja o primeiro a deixar uma ideia.
          </p></Card>
        )}
        {posts?.map((post) => (
          <Card key={post.id} className="space-y-2">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="font-display font-extrabold">{post.title}</h3>
                <p className="text-xs text-brand-muted">
                  {post.author_name} · {fmtWhen(post.created_at)}
                </p>
              </div>
              {post.mine && (
                <button type="button" aria-label="Excluir minha sugestão" onClick={() => void remove(post)}
                  className="grid h-11 w-11 place-items-center rounded-xl text-brand-muted hover:text-red-600">
                  <Trash2 className="h-5 w-5" />
                </button>
              )}
            </div>
            <p className="whitespace-pre-wrap text-sm">{post.body}</p>
            <div className="flex items-center gap-2 pt-1">
              <button type="button" onClick={() => void toggleLike(post)}
                aria-pressed={post.liked}
                className={cn('flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold',
                  post.liked ? 'bg-brand-orangeSoft text-brand-orangeDeep' : 'bg-brand-bg text-brand-muted')}>
                <Heart className={cn('h-4 w-4', post.liked && 'fill-brand-orange')} />
                Apoiar · {post.likes}
              </button>
              <button type="button" onClick={() => void toggleComments(post)}
                className="flex min-h-11 items-center gap-1.5 rounded-full bg-brand-bg px-3 text-sm font-semibold text-brand-muted">
                <MessageCircle className="h-4 w-4" /> Comentários · {post.comments}
              </button>
            </div>
            {openId === post.id && (
              <div className="space-y-2 border-t border-black/5 pt-3">
                {(comments[post.id] ?? []).map((c) => (
                  <div key={c.id} className={cn('rounded-2xl p-3', c.is_go ? 'bg-brand-black text-white' : 'bg-brand-bg')}>
                    <p className="flex items-center gap-2 text-xs font-bold">
                      {c.author_name}
                      {c.is_go && <Badge tone="orange">Equipe GOLEVA</Badge>}
                      <span className={c.is_go ? 'font-normal text-white/50' : 'font-normal text-brand-muted'}>
                        {fmtWhen(c.created_at)}
                      </span>
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{c.body}</p>
                  </div>
                ))}
                {(comments[post.id] ?? []).length === 0 && (
                  <p className="text-sm text-brand-muted">Nenhum comentário ainda.</p>
                )}
                <div className="flex items-end gap-2">
                  <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000}
                    placeholder="Comentar…" aria-label="Seu comentário" className="flex-1" />
                  <Button disabled={!draft.trim()} onClick={() => void sendComment(post)}>Enviar</Button>
                </div>
              </div>
            )}
          </Card>
        ))}

        <AppRatingCard />
      </Page>
      {role === 'courier' && <BottomNav items={courierNav} action={courierAction} />}
    </div>
  );
}
