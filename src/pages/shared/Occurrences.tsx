import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowUpCircle, CheckCircle2, Plus, Send } from 'lucide-react';
import { Page, PageHeader } from '@/components/layout';
import { Alert, Badge, Button, Card, Field, Select, Sheet, Skeleton, Textarea } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import {
  occurrenceActions, occurrenceWhere, REASON_LABEL, STATUS_LABEL, type Occurrence,
} from '@/lib/occurrences';

interface Message {
  id: string; author_role: string; author_name: string | null; body: string; created_at: string;
}

const ROLE_LABEL: Record<string, string> = { courier: 'Motoboy', merchant: 'Lojista', admin: 'Suporte GOLEVA' };

export default function Occurrences({ role }: { role: 'courier' | 'merchant' | 'admin' }) {
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState<Occurrence[] | null>(null);
  const [selected, setSelected] = useState<Occurrence | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [reason, setReason] = useState('other');
  const [description, setDescription] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ occurrences: Occurrence[] }>('/occurrences');
      setList(data.occurrences);
    } catch (e) { setList((cur) => cur ?? []); setMsg(errorMessage(e)); }
  }, []);

  const open = useCallback(async (id: string) => {
    try {
      const data = await apiGet<{ occurrence: Occurrence; messages: Message[] }>(`/occurrences/${id}`);
      setSelected(data.occurrence);
      setMessages(data.messages);
    } catch (e) { setMsg(errorMessage(e)); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const id = params.get('ocorrencia');
    if (id) open(id);
  }, [params, open]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try {
      await fn();
      setMsg(ok);
      await load();
      if (selected) await open(selected.id);
    } catch (e) { setMsg(errorMessage(e)); }
    setBusy(false);
  };

  const actions = selected ? occurrenceActions(selected, role) : null;
  const subtitle = role === 'admin'
    ? 'Fila do suporte: escaladas pelos lojistas e abertas direto para a GOLEVA.'
    : role === 'merchant'
      ? 'Ocorrências dos motoboys chegam aqui. Não resolveu? Escale para o suporte GOLEVA.'
      : 'Suas ocorrências vão direto para o lojista da corrida.';

  return (
    <Page wide={role === 'admin'}>
      <PageHeader title="Ocorrências" subtitle={subtitle}
        right={role === 'merchant' ? (
          <Button size="sm" onClick={() => setNewOpen(true)}><Plus className="h-4 w-4" />Nova</Button>
        ) : undefined} />
      {msg && <div className="mb-4"><Alert tone="gray">{msg}</Alert>
        <Button variant="outline" size="sm" className="mt-2" onClick={() => { setMsg(null); load(); }}>Tentar de novo</Button></div>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,420px)_1fr]">
        <div className="space-y-3">
          {list === null && <Skeleton className="h-40" />}
          {list?.length === 0 && (
            <Card className="text-center text-sm text-brand-muted">
              <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-emerald-500" />
              <p className="font-semibold text-brand-black">Nenhuma ocorrência por aqui.</p>
              <p className="mt-1">{role === 'merchant'
                ? 'Problema numa entrega? Abra uma ocorrência e o suporte GOLEVA ajuda.'
                : role === 'courier'
                  ? 'Se algo der errado numa corrida, abra a ocorrência pela tela da entrega.'
                  : 'Quando um lojista escalar um caso, ele aparece nesta fila.'}</p>
              {role === 'merchant' && (
                <Button size="sm" className="mt-3" onClick={() => setNewOpen(true)}>
                  <Plus className="h-4 w-4" />Nova ocorrência
                </Button>
              )}
            </Card>
          )}
          {(list ?? []).map((o) => (
            <button key={o.id} type="button" className="block w-full text-left"
              onClick={() => { setParams({ ocorrencia: o.id }); open(o.id); }}>
              <Card className={selected?.id === o.id ? 'ring-2 ring-brand-orange' : undefined}>
                <div className="flex items-start justify-between gap-3">
                  <p className="font-bold">{REASON_LABEL[o.reason] ?? o.reason}</p>
                  <Badge tone={o.status === 'resolved' || o.status === 'closed' ? 'green' : o.status === 'escalated' ? 'red' : 'orange'}>
                    {STATUS_LABEL[o.status]}
                  </Badge>
                </div>
                <p className="mt-1 text-sm text-brand-muted">
                  {o.delivery_code ? `Corrida ${o.delivery_code} · ` : ''}{occurrenceWhere(o)}
                  {o.courier_name ? ` · ${o.courier_name}` : ''}{o.merchant_name ? ` · ${o.merchant_name}` : ''}
                </p>
                {o.description && <p className="mt-1 line-clamp-2 text-sm">{o.description}</p>}
              </Card>
            </button>
          ))}
        </div>

        <div>
          {!selected ? (
            <Card className="hidden text-center text-sm text-brand-muted lg:block">
              <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-brand-orange" />
              Toque numa ocorrência para ver a conversa.
            </Card>
          ) : (
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-extrabold">{REASON_LABEL[selected.reason] ?? selected.reason}</h2>
                  <p className="text-sm text-brand-muted">
                    {selected.delivery_code ? `Corrida ${selected.delivery_code} · ` : ''}
                    {occurrenceWhere(selected)} · {STATUS_LABEL[selected.status]}
                  </p>
                </div>
                <Badge tone={selected.status === 'escalated' ? 'red' : 'orange'}>{STATUS_LABEL[selected.status]}</Badge>
              </div>
              {selected.description && <p className="mt-3 text-sm">{selected.description}</p>}

              <div className="mt-4 space-y-2">
                {messages.map((m) => (
                  <div key={m.id} className="rounded-2xl bg-brand-bg p-3 text-sm">
                    <p className="text-xs font-bold text-brand-muted">
                      {ROLE_LABEL[m.author_role] ?? m.author_role}{m.author_name ? ` · ${m.author_name}` : ''}
                    </p>
                    <p className="mt-0.5">{m.body}</p>
                  </div>
                ))}
                {messages.length === 0 && <p className="text-sm text-brand-muted">Sem respostas ainda.</p>}
              </div>

              {actions?.reply && (
                <div className="mt-4 flex gap-2">
                  <Textarea value={reply} onChange={(e) => setReply(e.target.value)}
                    placeholder="Responder…" maxLength={1000} className="min-h-[44px] flex-1" />
                  <Button loading={busy} disabled={!reply.trim()}
                    onClick={() => act(async () => {
                      await apiPost(`/occurrences/${selected.id}/messages`, { body: reply.trim() });
                      setReply('');
                    }, 'Resposta enviada.')}>
                    <Send className="h-4 w-4" />Enviar
                  </Button>
                </div>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                {actions?.escalate && (
                  <Button variant="outline" loading={busy}
                    onClick={() => act(() => apiPost(`/occurrences/${selected.id}/escalate`),
                      'Escalada para o suporte GOLEVA com todo o histórico.')}>
                    <ArrowUpCircle className="h-4 w-4" />Não resolvi — escalar ao suporte
                  </Button>
                )}
                {actions?.resolve && (
                  <Button loading={busy}
                    onClick={() => act(() => apiPost(`/occurrences/${selected.id}/resolve`),
                      'Ocorrência resolvida.')}>
                    <CheckCircle2 className="h-4 w-4" />Marcar como resolvida
                  </Button>
                )}
              </div>
            </Card>
          )}
        </div>
      </div>

      <Sheet open={newOpen} onClose={() => setNewOpen(false)} title="Nova ocorrência para o suporte">
        <div className="space-y-3">
          <Field label="Motivo">
            <Select value={reason} onChange={(e) => setReason(e.target.value)}>
              {Object.entries(REASON_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Detalhes">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
          </Field>
          <Button block size="lg" loading={busy} onClick={() => act(async () => {
            await apiPost('/occurrences', { reason, description: description.trim() || undefined });
            setNewOpen(false); setDescription('');
          }, 'Ocorrência enviada ao suporte GOLEVA.')}>Enviar ao suporte</Button>
        </div>
      </Sheet>
    </Page>
  );
}
