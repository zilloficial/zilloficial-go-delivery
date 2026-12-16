import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Lock, Megaphone } from 'lucide-react';
import {
  AUDIENCE_LABEL, groupTemplates, type BroadcastAudience, type BroadcastTemplate,
} from '@/lib/broadcastTemplates';
import { Alert, Badge, Button, Chips, Field, Input, Textarea } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { AdminPage } from './AdminLayout';

interface Recipient { id: string; full_name: string; pix_status: 'ativo' | 'pendente' }

// Biblioteca de modelos vem do servidor (fonte única): cada modelo tem
// público travado — Pix/repasse e demais modelos de motoboy nunca vão para
// lojista, modelo de lojista nunca vai para motoboy, só o geral vai a todos.

// ======================= AVISOS
export function AdminBroadcast() {
  const [audience, setAudience] = useState<BroadcastAudience>('couriers');
  const [templates, setTemplates] = useState<BroadcastTemplate[]>([]);
  const [template, setTemplate] = useState<BroadcastTemplate | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [couriers, setCouriers] = useState<Recipient[] | null>(null);
  const [merchantsCount, setMerchantsCount] = useState(0);
  const [selected, setSelected] = useState<Set<string> | null>(null); // null = todos os aprovados
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<{ couriers: Recipient[]; merchants_count: number }>('/admin/broadcast/recipients')
      .then((r) => { setCouriers(r.couriers); setMerchantsCount(r.merchants_count); })
      .catch(() => setCouriers([]));
    apiGet<{ templates: BroadcastTemplate[] }>('/admin/broadcast/templates')
      .then((r) => setTemplates(r.templates))
      .catch(() => setTemplates([]));
  }, []);

  const grouped = useMemo(() => groupTemplates(templates), [templates]);

  const useTemplate = (t: BroadcastTemplate) => {
    setTemplate(t); setAudience(t.audience);
    setTitle(t.title); setBody(t.body); setLink(t.link);
    if (t.audience === 'merchants') setSelected(null);
  };
  const clearTemplate = () => { setTemplate(null); setLink(null); };

  const pixPending = useMemo(() => (couriers ?? []).filter((c) => c.pix_status === 'pendente'), [couriers]);
  const courierCount = selected ? selected.size : (couriers?.length ?? 0);
  const recipients = audience === 'couriers' ? courierCount
    : audience === 'merchants' ? merchantsCount : courierCount + merchantsCount;

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev ?? (couriers ?? []).map((c) => c.id));
      if (next.has(id)) next.delete(id); else next.add(id);
      return next.size === (couriers?.length ?? 0) ? null : next;
    });
  };

  const send = async () => {
    const label = audience === 'couriers'
      ? `${courierCount} motoboy(s) aprovado(s)${selected ? ' selecionado(s)' : ''}`
      : audience === 'merchants' ? `${merchantsCount} lojista(s)`
        : `${recipients} pessoa(s) (motoboys aprovados e lojistas)`;
    const extra = audience === 'all'
      ? ' Atenção: este aviso vai para TODOS, motoboys aprovados e lojistas.'
      : template ? ` Modelo "${template.label}" (${AUDIENCE_LABEL[template.audience].toLowerCase()}).` : '';
    if (!confirm(`Enviar este aviso para ${label}?${extra}`)) return;
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ recipients: number }>('/admin/broadcast', {
        audience, title, body, link,
        courier_ids: audience !== 'merchants' && selected ? [...selected] : null,
        template_id: template?.id ?? null,
      });
      setMsg({ tone: 'green', text: `Aviso enviado para ${r.recipients} pessoa(s).` });
      setTitle(''); setBody(''); setLink(null); setSelected(null); setTemplate(null);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <AdminPage title="Avisos" subtitle="Orientações para motoboys e lojistas: vai para a central de notificações e por push para quem ativou.">
      <div className="card max-w-2xl space-y-4 p-5 md:p-7">
        <Field label="Para quem">
          {template ? (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="orange"><Lock className="mr-1 inline h-3.5 w-3.5" />{AUDIENCE_LABEL[template.audience]}</Badge>
              <span className="text-brand-muted">
                Público travado pelo modelo “{template.label}”.
              </span>
              <button type="button" className="font-bold text-brand-orange" onClick={clearTemplate}>
                limpar modelo e escrever livre
              </button>
            </p>
          ) : (
            <Chips value={audience} onChange={setAudience} options={[
              { value: 'couriers', label: `Motoboys aprovados (${couriers?.length ?? '…'})` },
              { value: 'merchants', label: `Lojistas (${merchantsCount})` },
              { value: 'all', label: 'Todos' },
            ]} />
          )}
        </Field>

        <div className="rounded-2xl bg-brand-orangeSoft p-4">
          <p className="text-sm font-bold">Modelos prontos</p>
          <p className="mt-1 text-sm text-brand-muted">
            Toque num modelo para preencher título, mensagem, público e destino.
            Você pode editar o texto antes de enviar. Modelo de motoboy nunca vai
            para lojista, e modelo de lojista nunca vai para motoboy.
            {pixPending.length > 0 && <> Hoje <b>{pixPending.length} motoboy(s)</b> estão com o Pix pendente.</>}
          </p>
          {(['couriers', 'merchants', 'all'] as BroadcastAudience[]).map((aud) => (
            grouped[aud].length > 0 && (
              <div key={aud} className="mt-3">
                <p className="text-xs font-bold uppercase tracking-wide text-brand-muted">{AUDIENCE_LABEL[aud]}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {grouped[aud].map((t) => (
                    <Button key={t.id} variant={template?.id === t.id ? 'primary' : 'outline'} className="min-h-11"
                      onClick={() => useTemplate(t)}>
                      {t.id === 'motoboy-pix-repasse' && <KeyRound className="h-4 w-4" />}{t.label}
                    </Button>
                  ))}
                  {aud === 'couriers' && pixPending.length > 0 && (
                    <Button variant="outline" className="min-h-11" onClick={() => {
                      const pix = templates.find((t) => t.id === 'motoboy-pix-repasse');
                      if (pix) useTemplate(pix);
                      setSelected(new Set(pixPending.map((c) => c.id)));
                    }}>Pix pendente ({pixPending.length})</Button>
                  )}
                </div>
              </div>
            )
          ))}
        </div>

        <Field label="Título"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Ative seu Pix para repasse" /></Field>
        <Field label="Mensagem"><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} /></Field>
        {link && (
          <p className="text-sm text-brand-muted">
            Ao tocar no aviso, abre: <b>{link}</b>
            {!template && (
              <>{' '}<button type="button" className="font-bold text-brand-orange" onClick={() => setLink(null)}>remover destino</button></>
            )}
          </p>
        )}

        {audience !== 'merchants' && couriers && couriers.length > 0 && (
          <Field label={`Motoboys que recebem (${courierCount} de ${couriers.length})`}>
            <div className="max-h-64 divide-y divide-black/5 overflow-y-auto rounded-2xl border border-black/10">
              {couriers.map((c) => {
                const checked = !selected || selected.has(c.id);
                return (
                  <label key={c.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                    <input type="checkbox" checked={checked} onChange={() => toggle(c.id)} className="h-5 w-5 accent-brand-orange" />
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold">{c.full_name}</span>
                    {c.pix_status === 'ativo'
                      ? <Badge tone="green">Pix ativo</Badge>
                      : <Badge tone="red">Pix pendente</Badge>}
                  </label>
                );
              })}
            </div>
          </Field>
        )}

        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button size="lg" loading={busy} disabled={title.trim().length < 3 || body.trim().length < 3 || recipients === 0} onClick={send}>
          <Megaphone className="h-4 w-4" />Enviar aviso para {recipients} pessoa(s)
        </Button>
      </div>
    </AdminPage>
  );
}
