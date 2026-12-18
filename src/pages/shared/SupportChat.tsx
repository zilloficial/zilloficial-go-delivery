import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Clock3, Headset, Send } from 'lucide-react';
import { BottomNav, courierAction, courierNav, merchantNav } from '@/components/layout';
import { Alert, Button, Card } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { apiGet, apiPost, subscribeEvents } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { time } from '@/lib/format';
import {
  SUPPORT_STATUS_LABEL,
  type SupportConversation, type SupportHours, type SupportMessage,
} from '@/lib/support';

interface SupportPayload {
  conversation: SupportConversation | null;
  messages: SupportMessage[];
  hours: SupportHours;
  label: string;
  within_hours: boolean;
}

/**
 * Área de mensagens do chat: altura fixa de quem a contém e rolagem
 * interna só aqui — a página nunca cresce nem rola por fora (o antigo
 * scrollIntoView arrastava a página inteira a cada mensagem).
 * Ao abrir, enviar ou receber, desce para a última mensagem; se a pessoa
 * rolou para cima para reler, mensagem nova não a arrasta de volta.
 */
export function SupportBubbles({ messages, mineKind, className }: {
  messages: SupportMessage[];
  mineKind: 'user' | 'support';
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const firstRef = useRef(true);
  const lastId = messages[messages.length - 1]?.id;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (firstRef.current || nearBottomRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: firstRef.current ? 'auto' : 'smooth' });
    }
    firstRef.current = false;
  }, [lastId, messages.length]);

  return (
    <div
      ref={scrollRef}
      data-support-messages
      onScroll={(e) => {
        const el = e.currentTarget;
        nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
      className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]', className)}
    >
      {!messages.length ? (
        <p className="py-8 text-center text-sm text-brand-muted">Nenhuma mensagem ainda. Conte o que aconteceu.</p>
      ) : (
        <div className="space-y-2">
          {messages.map((m) => m.sender_kind === 'system' ? (
            <p key={m.id} className="mx-auto max-w-[92%] rounded-2xl bg-brand-bg px-3 py-2 text-center text-xs text-brand-muted">
              {m.body}
            </p>
          ) : (
            <div key={m.id} className={cn('flex', m.sender_kind === mineKind ? 'justify-end' : 'justify-start')}>
              <div className={cn('max-w-[85%] rounded-3xl px-4 py-2.5 text-sm shadow-sm',
                m.sender_kind === mineKind
                  ? 'rounded-br-md bg-go-gradient text-white'
                  : 'rounded-bl-md bg-white text-brand-black')}>
                {m.sender_kind !== mineKind && m.sender_name && (
                  <p className="mb-0.5 text-xs font-bold text-brand-orange">
                    {m.sender_kind === 'support' ? `${m.sender_name} · suporte GOLEVA` : m.sender_name}
                  </p>
                )}
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
                <p className={cn('mt-1 text-right text-caption', m.sender_kind === mineKind ? 'text-white/70' : 'text-brand-muted')}>
                  {time(m.created_at)}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Altura visível real (visualViewport): com o teclado do celular aberto a
 * barra de digitar acompanha e continua visível, sem quebrar o layout fixo.
 */
export function useVisibleHeight() {
  const [height, setHeight] = useState<number | undefined>(undefined);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const banner = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--go-top-banner'),
      ) || 0;
      setHeight(Math.max(320, vv.height - banner));
    };
    update();
    vv.addEventListener('resize', update);
    return () => vv.removeEventListener('resize', update);
  }, []);
  return height;
}

/** Caixa de escrever do chat (Enter envia, Shift+Enter quebra linha). */
export function SupportComposer({ onSend, disabled, placeholder }: {
  onSend: (body: string) => Promise<void>;
  disabled?: boolean;
  placeholder: string;
}) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true); setErr(null);
    try {
      await onSend(text);
      setBody('');
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <div>
      {err && <div className="mb-2"><Alert tone="red">{err}</Alert></div>}
      <div className="flex items-end gap-2">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
          }}
          rows={1}
          maxLength={2000}
          disabled={disabled}
          placeholder={placeholder}
          aria-label="Mensagem para o suporte"
          className="input min-h-12 flex-1 resize-none py-3"
        />
        <Button size="icon" className="h-12 w-12 shrink-0" loading={busy}
          disabled={disabled || !body.trim()} onClick={send} aria-label="Enviar mensagem">
          <Send className="h-5 w-5" />
        </Button>
      </div>
    </div>
  );
}

/** Chat ao vivo com o suporte GOLEVA (lojista e motoboy, mesma tela). */
export default function SupportChat() {
  const { profile } = useAuth();
  const isCourier = profile?.role === 'courier';
  const [data, setData] = useState<SupportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiGet<SupportPayload>('/support');
      setData(r);
      setErr(null);
      void apiPost('/support/read').catch(() => undefined);
    } catch (e) { setErr(errorMessage(e)); }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const off = subscribeEvents((event) => {
      if (event.type === 'support.message') void load();
    });
    // Polling de segurança: SSE caído não deixa o chat mudo.
    const t = setInterval(() => { void load(); }, 15_000);
    return () => { off(); clearInterval(t); };
  }, [load]);

  const conversation = data?.conversation ?? null;
  const closed = conversation?.status === 'closed';

  const visibleHeight = useVisibleHeight();

  return (
    <div
      className="flex h-[calc(100vh-var(--go-top-banner,0px))] h-[calc(100dvh-var(--go-top-banner,0px))] flex-col overflow-hidden bg-brand-bg"
      style={visibleHeight ? { height: visibleHeight } : undefined}
    >
      <header className="shrink-0 bg-brand-black text-white">
        <div className="mx-auto flex w-full max-w-xl items-center gap-3 px-5 pb-4 safe-top [--safe-top-pad:1rem] md:max-w-3xl md:px-8">
          <Link to={isCourier ? '/entregador/perfil' : '/lojista/perfil'} aria-label="Voltar ao perfil"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white/10">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-go-gradient">
            <Headset className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg font-extrabold leading-tight">Suporte GOLEVA</h1>
            <p className="truncate text-sm text-white/60">
              {conversation
                ? `${SUPPORT_STATUS_LABEL[conversation.status]}${conversation.assigned_name ? ` · ${conversation.assigned_name}` : ''}`
                : 'Fale direto com a plataforma'}
            </p>
          </div>
        </div>
      </header>

      <main className={cn(
        'mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col px-5 pt-3 md:max-w-3xl md:px-8',
        // Espaço da barra de navegação fixa de baixo (lojista some no md+).
        isCourier
          ? 'pb-[calc(env(safe-area-inset-bottom,0px)+5.25rem)]'
          : 'pb-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:pb-4',
      )}>
        {data && (
          <p className={cn('mb-3 flex shrink-0 items-center gap-2 rounded-2xl px-3 py-2 text-xs font-semibold',
            data.within_hours ? 'bg-emerald-50 text-emerald-700' : 'bg-brand-orangeSoft text-orange-800')}>
            <Clock3 className="h-4 w-4 shrink-0" />
            {data.within_hours
              ? `Plantão de suporte agora · horário: ${data.label}`
              : `Fora do horário de suporte (${data.label}). Deixe sua mensagem: responderemos assim que possível.`}
          </p>
        )}
        {err && <div className="mb-3 shrink-0"><Alert tone="red">{err}</Alert></div>}
        <Card className="flex min-h-0 flex-1 flex-col p-3 sm:p-4">
          {loading
            ? <p className="py-8 text-center text-sm text-brand-muted">Carregando conversa…</p>
            : <SupportBubbles messages={data?.messages ?? []} mineKind="user" className="pr-1" />}
        </Card>
        <div className="shrink-0 pb-1 pt-3">
          <SupportComposer
            placeholder={closed ? 'Conversa encerrada — mande uma mensagem para abrir outra' : 'Escreva para o suporte…'}
            onSend={async (body) => {
              await apiPost('/support/messages', { body });
              await load();
            }}
          />
        </div>
      </main>
      {isCourier
        ? <BottomNav items={courierNav} action={courierAction} />
        : <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />}
    </div>
  );
}
