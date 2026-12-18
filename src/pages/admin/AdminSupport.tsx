import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCheck, Clock3, Hand, Headset, Search } from 'lucide-react';
import { Alert, Badge, Button, Card, Chips, Field, Input } from '@/components/ui';
import { useAdmin } from '@/hooks/useAdmin';
import { apiGet, apiPost, apiPut, subscribeEvents } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, km, time } from '@/lib/format';
import { useSignedUrl } from '@/lib/storage';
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
  const [search, setSearch] = useState('');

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
  const term = search.trim().toLowerCase();
  const conversations = (queue?.conversations ?? []).filter((c) => !term
    || supportWho(c).toLowerCase().includes(term)
    || (c.last_body ?? '').toLowerCase().includes(term));
  const backToList = () => { setSelectedId(null); setDetail(null); };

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

      {/* Painel estilo WhatsApp: lateral com as conversas + conversa aberta,
          altura fixa e rolagem interna nas duas colunas. No celular, lista e
          conversa são telas alternadas, com voltar. */}
      <div className={cn(
        'flex h-[calc(100dvh-22rem)] min-h-[20rem] overflow-hidden rounded-4xl bg-white shadow-soft ring-1 ring-black/5 lg:h-[calc(100dvh-15rem)] lg:min-h-[26rem]',
        // Celular com conversa aberta: tela cheia, igual ao WhatsApp —
        // cabeçalho e barra de digitar sempre visíveis, mensagens rolam.
        selectedId && 'max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:top-[var(--go-top-banner,0px)] max-lg:z-40 max-lg:h-auto max-lg:min-h-0 max-lg:rounded-none',
      )}>
        <aside className={cn(
          'min-h-0 w-full shrink-0 flex-col border-r border-black/5 lg:flex lg:w-[380px]',
          selectedId ? 'hidden lg:flex' : 'flex',
        )}>
          <div className="shrink-0 border-b border-black/5 p-3">
            <label className="flex items-center gap-2 rounded-2xl bg-brand-bg px-3 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-brand-muted" />
              <input value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar pessoa ou loja…"
                aria-label="Buscar conversa"
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-brand-muted" />
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {!queue ? (
              <p className="p-4 text-sm text-brand-muted">Carregando fila…</p>
            ) : conversations.length === 0 ? (
              <p className="flex items-center gap-2 p-4 text-sm text-brand-muted">
                <Headset className="h-5 w-5 shrink-0 text-brand-orange" />
                {term ? 'Ninguém encontrado nessa busca.'
                  : `Nenhuma conversa ${tab === 'waiting' ? 'aguardando. Fila zerada 🎉' : 'nesta aba.'}`}
              </p>
            ) : (
              <ul className="divide-y divide-black/5">
                {conversations.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => open(c.id)}
                      aria-current={selectedId === c.id || undefined}
                      className={cn('flex w-full items-start gap-3 p-3 text-left transition hover:bg-brand-bg',
                        selectedId === c.id && 'bg-brand-orangeSoft')}>
                      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-go-gradient font-display font-bold text-white">
                        {(c.store_name ?? c.user_name).trim().charAt(0).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate font-semibold">
                            {c.user_role === 'merchant' ? (c.store_name ?? c.user_name) : c.user_name}
                          </span>
                          <span className={cn('shrink-0 text-xs', c.support_unread > 0 ? 'font-bold text-brand-orange' : 'text-brand-muted')}>
                            {time(c.last_message_at)}
                          </span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-2">
                          <span className={cn('min-w-0 flex-1 truncate text-sm',
                            c.support_unread > 0 ? 'font-semibold text-brand-black' : 'text-brand-muted')}>
                            {c.last_body ?? '—'}
                          </span>
                          {c.support_unread > 0 && (
                            <span className="grid h-6 min-w-6 shrink-0 place-items-center rounded-full bg-brand-orange px-1.5 text-xs font-bold text-white">
                              {c.support_unread > 9 ? '9+' : c.support_unread}
                            </span>
                          )}
                        </span>
                        <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <Badge tone={c.user_role === 'merchant' ? 'orange' : 'gray'}>
                            {c.user_role === 'merchant' ? `Lojista · ${c.user_name}` : 'Entregador'}
                          </Badge>
                          <Badge tone={STATUS_TONE[c.status]}>{SUPPORT_STATUS_LABEL[c.status]}</Badge>
                          {c.assigned_name && <Badge>{c.assigned_name}</Badge>}
                          <span className="text-xs text-brand-muted">{dateTime(c.last_message_at)}</span>
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        <section className={cn(
          'min-h-0 min-w-0 flex-1 flex-col bg-brand-bg/60',
          selectedId ? 'flex' : 'hidden lg:flex',
        )}>
          {!conversation ? (
            <div className="grid flex-1 place-items-center p-8 text-center">
              <div>
                <Headset className="mx-auto h-10 w-10 text-brand-orange" />
                <p className="mt-3 font-display font-extrabold">Selecione uma conversa</p>
                <p className="mt-1 text-sm text-brand-muted">
                  Toque numa pessoa da lista ao lado para atender.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-black/5 bg-white px-3 py-2.5 sm:px-4">
                <button type="button" onClick={backToList} aria-label="Voltar para a lista de conversas"
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl hover:bg-brand-bg lg:hidden">
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <span className="hidden h-11 w-11 shrink-0 place-items-center rounded-full bg-go-gradient font-display font-bold text-white min-[420px]:grid">
                  {(conversation.store_name ?? conversation.user_name).trim().charAt(0).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display font-extrabold">{supportWho(conversation)}</p>
                  <p className="truncate text-xs text-brand-muted">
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
                      <Hand className="h-4 w-4" /><span className="hidden sm:inline">Assumir</span>
                    </Button>
                    <Button size="sm" variant="dark" loading={busy}
                      onClick={() => act(
                        () => apiPost(`/admin/support/conversations/${conversation.id}/close`),
                        'Conversa encerrada.')}>
                      <CheckCheck className="h-4 w-4" /><span className="hidden sm:inline">Encerrar</span>
                    </Button>
                  </>
                )}
              </div>
              <SupportBubbles messages={detail?.messages ?? []} mineKind="support" className="px-3 py-3 sm:px-4" />
              {conversation.status === 'closed' ? (
                <p className="shrink-0 bg-white px-3 py-3 text-center text-xs text-brand-muted">
                  Conversa encerrada. Se a pessoa mandar outra mensagem, abre uma nova na fila.
                </p>
              ) : (
                <div className="shrink-0 border-t border-black/5 bg-white px-3 py-2.5 pb-[calc(env(safe-area-inset-bottom,0px)+0.625rem)] sm:px-4">
                  <SupportComposer
                    placeholder="Responder como suporte GOLEVA…"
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
        </section>
      </div>

      <RouteJustificationsCard />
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

interface RouteJustification {
  id: string; reason: string; statement: string; photo_path: string;
  status: 'pending' | 'approved' | 'denied'; created_at: string;
  delivery_code: string; delivery_status: string; cancel_kind: string | null;
  distance_m: number; route_ridden_m: number; route_deviation_max_m: number;
  price_total_cents: number; courier_payout_cents: number;
  merchant_name: string | null; courier_name: string | null;
}
const JUSTIFY_REASON: Record<string, string> = {
  blitz: 'Blitz / fiscalização', acidente: 'Acidente na via',
  rua_fechada: 'Rua fechada / obra', outro: 'Outro motivo',
};

/** Chamados de desvio justificado: aprovar libera o valor, negar mantém. */
function RouteJustificationsCard() {
  const [rows, setRows] = useState<RouteJustification[]>([]);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await apiGet<{ justifications: RouteJustification[] }>('/admin/route-justifications');
      setRows(r.justifications ?? []);
    } catch { /* fila de suporte segue sem este cartão */ }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const decide = async (id: string, approve: boolean) => {
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ status: string; missing_cents?: number }>(
        `/admin/route-justifications/${id}/decide`, { approve });
      if (r.status === 'pending_negative_cap') {
        // Teto de -R$ 8,00: não debitou nem pagou; segue pendente até
        // o lojista recarregar o suficiente.
        setMsg({ tone: 'red', text:
          `Aprovação bloqueada pelo teto de saldo negativo (-R$ 8,00): nada foi debitado e o entregador ainda não recebeu. `
          + `O lojista precisa recarregar pelo menos ${brl(r.missing_cents ?? 0)} em créditos; depois aprove de novo.` });
      } else {
        setMsg({ tone: 'green', text: approve
          ? 'Justificativa aprovada: valor liberado ao entregador e cobrado do lojista.'
          : 'Justificativa negada: cancelamento e estorno mantidos.' });
      }
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const pending = rows.filter((r) => r.status === 'pending');
  return (
    <Card className="mt-4">
      <h2 className="font-display text-lg font-extrabold">
        Desvios justificados {pending.length > 0 && <Badge tone="orange">{pending.length} aguardando</Badge>}
      </h2>
      <p className="mt-1 text-sm text-brand-muted">
        Blitz, acidente ou rua fechada com foto e depoimento. Aprovar reverte o estorno
        (debita os créditos do lojista) e credita o valor ao entregador; negar mantém o cancelamento.
        Se o débito passaria do teto de saldo negativo (-R$ 8,00), a aprovação fica pendente
        até o lojista recarregar o suficiente — nada é debitado nem pago antes disso.
      </p>
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {rows.length === 0
        ? <p className="mt-3 text-sm text-brand-muted">Nenhuma justificativa de desvio.</p>
        : (
          <ul className="mt-3 space-y-3">
            {rows.map((r) => (
              <li key={r.id} className="rounded-2xl border border-black/10 p-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>{r.delivery_code}</strong>
                  <Badge tone={r.status === 'pending' ? 'yellow' : r.status === 'approved' ? 'green' : 'gray'}>
                    {r.status === 'pending' ? 'Em análise' : r.status === 'approved' ? 'Aprovada' : 'Negada'}
                  </Badge>
                  <span className="text-brand-muted">{JUSTIFY_REASON[r.reason] ?? r.reason} · {dateTime(r.created_at)}</span>
                </div>
                <p className="mt-2 text-sm">
                  Entregador: <strong>{r.courier_name ?? '—'}</strong> · Lojista: <strong>{r.merchant_name ?? '—'}</strong>
                  {' '}· Valor da entrega: <strong>{brl(r.courier_payout_cents)}</strong>
                  {' '}· Rota cobrada: {km(r.distance_m)} · Rodou: {km(r.route_ridden_m)}
                  {r.route_deviation_max_m > 0 && <> · Afastamento máx.: {r.route_deviation_max_m} m</>}
                  {r.cancel_kind && <> · Cancelada por: {r.cancel_kind === 'deadline' ? 'prazo' : 'desvio'}</>}
                </p>
                <p className="mt-2 rounded-xl bg-brand-bg p-3 text-sm">“{r.statement}”</p>
                <JustificationPhoto path={r.photo_path} />
                {r.status === 'pending' && (
                  <div className="mt-3 flex gap-2">
                    <Button loading={busy} onClick={() => decide(r.id, true)}>Aprovar e liberar valor</Button>
                    <Button variant="outline" loading={busy} onClick={() => decide(r.id, false)}>Negar</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
    </Card>
  );
}

function JustificationPhoto({ path }: { path: string }) {
  const url = useSignedUrl('delivery-proofs', path);
  if (!url) return <p className="mt-2 text-xs text-brand-muted">Carregando foto da justificativa…</p>;
  return <img src={url} alt="Foto do local do desvio" className="mt-3 max-h-72 rounded-2xl object-cover" />;
}
