import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Clock3, Headset, Send } from 'lucide-react';
import { BottomNav, courierAction, courierNav, merchantNav, Page } from '@/components/layout';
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

/** Bolhas do chat (reaproveitadas na fila do plantão). */
export function SupportBubbles({ messages, mineKind }: {
  messages: SupportMessage[];
  mineKind: 'user' | 'support';
}) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);
  if (!messages.length) {
    return <p className="py-8 text-center text-sm text-brand-muted">Nenhuma mensagem ainda. Conte o que aconteceu.</p>;
  }
  return (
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
                {m.sender_kind === 'support' ? `${m.sender_name} · suporte GO` : m.sender_name}
              </p>
            )}
            <p className="whitespace-pre-wrap break-words">{m.body}</p>
            <p className={cn('mt-1 text-right text-caption', m.sender_kind === mineKind ? 'text-white/70' : 'text-brand-muted')}>
              {time(m.created_at)}
            </p>
          </div>
        </div>
      ))}
      <div ref={endRef} />
    </div>
  );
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
          rows={2}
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

/** Chat ao vivo com o suporte GO (lojista e motoboy, mesma tela). */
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

  return (
    <div className="min-h-dvh bg-brand-bg">
      <header className="bg-brand-black text-white">
        <div className="mx-auto flex w-full max-w-xl items-center gap-3 px-5 pb-5 safe-top [--safe-top-pad:1.25rem] md:max-w-3xl md:px-8">
          <Link to={isCourier ? '/entregador/perfil' : '/lojista/perfil'} aria-label="Voltar ao perfil"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white/10">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-go-gradient">
            <Headset className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg font-extrabold leading-tight">Suporte GO</h1>
            <p className="truncate text-sm text-white/60">
              {conversation
                ? `${SUPPORT_STATUS_LABEL[conversation.status]}${conversation.assigned_name ? ` · ${conversation.assigned_name}` : ''}`
                : 'Fale direto com a plataforma'}
            </p>
          </div>
        </div>
      </header>

      <Page className="pt-4">
        {data && (
          <p className={cn('mb-3 flex items-center gap-2 rounded-2xl px-3 py-2 text-xs font-semibold',
            data.within_hours ? 'bg-emerald-50 text-emerald-700' : 'bg-brand-orangeSoft text-orange-800')}>
            <Clock3 className="h-4 w-4 shrink-0" />
            {data.within_hours
              ? `Plantão de suporte agora · horário: ${data.label}`
              : `Fora do horário de suporte (${data.label}). Deixe sua mensagem: responderemos assim que possível.`}
          </p>
        )}
        {err && <div className="mb-3"><Alert tone="red">{err}</Alert></div>}
        <Card className="min-h-[46dvh]">
          {loading
            ? <p className="py-8 text-center text-sm text-brand-muted">Carregando conversa…</p>
            : <SupportBubbles messages={data?.messages ?? []} mineKind="user" />}
        </Card>
        <div className="sticky bottom-24 mt-3 rounded-3xl bg-brand-bg/95 p-1 backdrop-blur md:bottom-4">
          <SupportComposer
            placeholder={closed ? 'Conversa encerrada — mande uma mensagem para abrir outra' : 'Escreva para o suporte…'}
            onSend={async (body) => {
              await apiPost('/support/messages', { body });
              await load();
            }}
          />
        </div>
      </Page>
      {isCourier
        ? <BottomNav items={courierNav} action={courierAction} />
        : <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />}
    </div>
  );
}
