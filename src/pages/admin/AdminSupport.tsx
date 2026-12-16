import { useCallback, useEffect, useState } from 'react';
import { CheckCheck, Clock3, Hand, Headset } from 'lucide-react';
import { Alert, Badge, Button, Card, Chips, Field, Input } from '@/components/ui';
import { useAdmin } from '@/hooks/useAdmin';
import { apiGet, apiPost, apiPut, subscribeEvents } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { dateTime } from '@/lib/format';
import {
  SUPPORT_DAY_LABEL, SUPPORT_STATUS_LABEL, supportWho,
  type SupportConversation, type SupportHours, type SupportMessage, type SupportStatus,
} from '@/lib/support';
import { SupportBubbles, SupportComposer } from '@/pages/shared/SupportChat';
import { AdminPage } from './AdminLayout';

interface QueuePayload {
  conversations: SupportConversation[];
  counts: { waiting: number; active: number; closed: number; unread: number } | null;
  hours: SupportHours;
  label: string;
  within_hours: boolean;
}

const TABS: { value: SupportStatus | 'all'; label: string }[] = [
  { value: 'waiting', label: 'Aguardando' },
  { value: 'active', label: 'Em atendimento' },
  { value: 'closed', label: 'Encerradas' },
  { value: 'all', label: 'Todas' },
];

const STATUS_TONE: Record<SupportStatus, 'yellow' | 'green' | 'gray'> = {
  waiting: 'yellow', active: 'green', closed: 'gray',
};

/** Fila do plantão de suporte: assumir, responder e encerrar. */
export function AdminSupport() {
  const { info } = useAdmin();
  const [tab, setTab] = useState<SupportStatus | 'all'>('waiting');
  const [queue, setQueue] = useState<QueuePayload | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ conversation: SupportConversation; messages: SupportMessage[] } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadQueue = useCallback(async () => {
    try {
      const q = tab === 'all' ? '' : `?status=${tab}`;
      setQueue(await apiGet<QueuePayload>(`/admin/support/conversations${q}`));
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  }, [tab]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      setDetail(await apiGet(`/admin/support/conversations/${id}`));
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  }, []);

  useEffect(() => { void loadQueue(); }, [loadQueue]);
  useEffect(() => {
    const off = subscribeEvents((event) => {
      if (event.type !== 'support.message') return;
      void loadQueue();
      if (selectedId) void loadDetail(selectedId);
    });
    const t = setInterval(() => { void loadQueue(); }, 20_000);
    return () => { off(); clearInterval(t); };
  }, [loadQueue, loadDetail, selectedId]);

  const open = (id: string) => { setSelectedId(id); void loadDetail(id); };
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'green', text: ok });
      await loadQueue();
      if (selectedId) await loadDetail(selectedId);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  const counts = queue?.counts;
  const conversation = detail?.conversation ?? null;

  return (
    <AdminPage
      title="Suporte"
      subtitle="Chat ao vivo com lojistas e motoboys — quem atende é o plantonista cadastrado em Equipe (área Suporte)"
    >
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Chips
          options={TABS.map((t) => ({
            value: t.value,
            label: counts && t.value !== 'all'
              ? `${t.label} (${counts[t.value]})`
              : t.label,
          }))}
          value={tab}
          onChange={(v) => setTab(v as SupportStatus | 'all')}
        />
        {queue && (
          <Badge tone={queue.within_hours ? 'green' : 'yellow'}>
            <Clock3 className="h-3.5 w-3.5" />
            {queue.within_hours ? 'Dentro do horário' : 'Fora do horário'} · {queue.label}
          </Badge>
        )}
        {!!counts?.unread && <Badge tone="orange">{counts.unread} não lida(s)</Badge>}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[380px_1fr]">
        <Card className="p-2">
          {!queue ? (
            <p className="p-4 text-sm text-brand-muted">Carregando fila…</p>
          ) : queue.conversations.length === 0 ? (
            <p className="flex items-center gap-2 p-4 text-sm text-brand-muted">
              <Headset className="h-5 w-5 text-brand-orange" />
              Nenhuma conversa {tab === 'waiting' ? 'aguardando. Fila zerada 🎉' : 'nesta aba.'}
            </p>
          ) : (
            <ul className="divide-y divide-black/5">
              {queue.conversations.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => open(c.id)}
                    className={cn('w-full rounded-2xl p-3 text-left transition hover:bg-brand-bg',
                      selectedId === c.id && 'bg-brand-orangeSoft')}>
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-semibold">{supportWho(c)}</span>
                      {c.support_unread > 0 && (
                        <span className="grid h-6 min-w-6 shrink-0 place-items-center rounded-full bg-brand-orange px-1.5 text-xs font-bold text-white">
                          {c.support_unread > 9 ? '9+' : c.support_unread}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-brand-muted">{c.last_body ?? '—'}</span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone={STATUS_TONE[c.status]}>{SUPPORT_STATUS_LABEL[c.status]}</Badge>
                      {c.assigned_name && <Badge>{c.assigned_name}</Badge>}
                      <span className="text-xs text-brand-muted">{dateTime(c.last_message_at)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          {!conversation ? (
            <p className="py-10 text-center text-sm text-brand-muted">
              Toque numa conversa da fila para atender.
            </p>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-black/5 pb-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display font-extrabold">{supportWho(conversation)}</p>
                  <p className="text-xs text-brand-muted">
                    {SUPPORT_STATUS_LABEL[conversation.status]}
                    {conversation.assigned_name ? ` · plantonista: ${conversation.assigned_name}` : ' · ninguém assumiu ainda'}
                  </p>
                </div>
                {conversation.status !== 'closed' && (
                  <>
                    <Button size="sm" variant="outline" loading={busy}
                      onClick={() => act(
                        () => apiPost(`/admin/support/conversations/${conversation.id}/assign`),
                        'Conversa assumida por você.')}>
                      <Hand className="h-4 w-4" /> Assumir
                    </Button>
                    <Button size="sm" variant="dark" loading={busy}
                      onClick={() => act(
                        () => apiPost(`/admin/support/conversations/${conversation.id}/close`),
                        'Conversa encerrada.')}>
                      <CheckCheck className="h-4 w-4" /> Encerrar
                    </Button>
                  </>
                )}
              </div>
              <div className="max-h-[52dvh] overflow-y-auto pr-1">
                <SupportBubbles messages={detail?.messages ?? []} mineKind="support" />
              </div>
              {conversation.status === 'closed' ? (
                <p className="mt-3 rounded-2xl bg-brand-bg px-3 py-2 text-center text-xs text-brand-muted">
                  Conversa encerrada. Se a pessoa mandar outra mensagem, abre uma nova na fila.
                </p>
              ) : (
                <div className="mt-3">
                  <SupportComposer
                    placeholder="Responder como suporte GO…"
                    onSend={async (body) => {
                      await apiPost(`/admin/support/conversations/${conversation.id}/messages`, { body });
                      await loadDetail(conversation.id);
                      await loadQueue();
                    }}
                  />
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      {info?.is_superadmin && queue && (
        <SupportHoursCard
          initial={queue.hours}
          onSaved={() => { void loadQueue(); }}
        />
      )}
    </AdminPage>
  );
}

/** Horário do plantão (só super admin vê/edita). */
function SupportHoursCard({ initial, onSaved }: { initial: SupportHours; onSaved: () => void }) {
  const [form, setForm] = useState<SupportHours>(initial);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setForm(initial); }, [initial]);

  const toggleDay = (day: number) => setForm((f) => ({
    ...f,
    days: f.days.includes(day) ? f.days.filter((d) => d !== day) : [...f.days, day].sort(),
  }));

  const save = async () => {
    if (!form.days.length) return setMsg({ tone: 'red', text: 'Escolha ao menos um dia.' });
    setBusy(true); setMsg(null);
    try {
      await apiPut('/admin/support/hours', form);
      setMsg({ tone: 'green', text: 'Horário de suporte salvo.' });
      onSaved();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <Card className="mt-4">
      <h2 className="font-display text-lg font-extrabold">Horário de suporte</h2>
      <p className="mt-1 text-sm text-brand-muted">
        Fora desse horário, quem abrir o chat vê o aviso honesto e a conversa fica na fila.
        Quem atende é cadastrado em Equipe, na área <strong>Suporte</strong>.
      </p>
      <label className="mt-3 flex min-h-11 items-center gap-2 font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-brand-orange"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
        Horário de suporte ativo
      </label>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {SUPPORT_DAY_LABEL.map((label, day) => (
          <button key={label} type="button" onClick={() => toggleDay(day)}
            aria-pressed={form.days.includes(day)}
            className={cn('min-h-11 rounded-full px-3.5 text-sm font-semibold transition',
              form.days.includes(day) ? 'bg-go-gradient text-white' : 'bg-black/5 text-brand-muted')}>
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3 grid max-w-md grid-cols-2 gap-3">
        <Field label="Início">
          <Input type="time" value={form.start}
            onChange={(e) => setForm({ ...form, start: e.target.value })} />
        </Field>
        <Field label="Fim">
          <Input type="time" value={form.end}
            onChange={(e) => setForm({ ...form, end: e.target.value })} />
        </Field>
      </div>
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Button className="mt-3" loading={busy} onClick={save}>Salvar horário</Button>
    </Card>
  );
}
