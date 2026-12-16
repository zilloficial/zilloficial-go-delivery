import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Megaphone } from 'lucide-react';
import { Alert, Badge, Button, Chips, Field, Input, Textarea } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { AdminPage } from './AdminLayout';

interface Recipient { id: string; full_name: string; pix_status: 'ativo' | 'pendente' }

// Modelo pronto: orientar o motoboy a ativar o Pix em Ganhos > Pix.
// Editável antes de enviar; o toque no aviso abre Ganhos já no painel Pix.
const PIX_TEMPLATE = {
  title: 'Ative seu Pix para repasse',
  body: 'Se ainda não ativou o seu Pix, vá na aba Ganhos > Pix e ative o seu Pix para receber os valores dos seus repasses.',
  link: '/entregador/ganhos?pix=1',
};

// ======================= AVISOS
export function AdminBroadcast() {
  const [audience, setAudience] = useState<'merchants' | 'couriers' | 'all'>('couriers');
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
  }, []);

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
    if (!confirm(`Enviar este aviso para ${label}?`)) return;
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ recipients: number }>('/admin/broadcast', {
        audience, title, body, link,
        courier_ids: audience !== 'merchants' && selected ? [...selected] : null,
      });
      setMsg({ tone: 'green', text: `Aviso enviado para ${r.recipients} pessoa(s).` });
      setTitle(''); setBody(''); setLink(null); setSelected(null);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <AdminPage title="Avisos" subtitle="Orientações para motoboys e lojistas: vai para a central de notificações e por push para quem ativou.">
      <div className="card max-w-2xl space-y-4 p-5 md:p-7">
        <Field label="Para quem">
          <Chips value={audience} onChange={setAudience} options={[
            { value: 'couriers', label: `Motoboys aprovados (${couriers?.length ?? '…'})` },
            { value: 'merchants', label: `Lojistas (${merchantsCount})` },
            { value: 'all', label: 'Todos' },
          ]} />
        </Field>

        <div className="rounded-2xl bg-orange-50 p-4">
          <p className="text-sm font-bold">Modelo pronto</p>
          <p className="mt-1 text-sm text-brand-muted">
            “{PIX_TEMPLATE.title} — {PIX_TEMPLATE.body}” O toque no aviso abre Ganhos &gt; Pix.
            {pixPending.length > 0 && <> Hoje <b>{pixPending.length} motoboy(s)</b> estão com o Pix pendente.</>}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" className="min-h-11" onClick={() => {
              setAudience('couriers'); setTitle(PIX_TEMPLATE.title); setBody(PIX_TEMPLATE.body); setLink(PIX_TEMPLATE.link);
            }}><KeyRound className="h-4 w-4" />Usar modelo do Pix</Button>
            {pixPending.length > 0 && (
              <Button variant="outline" className="min-h-11" onClick={() => {
                setAudience('couriers'); setSelected(new Set(pixPending.map((c) => c.id)));
              }}>Selecionar só Pix pendente ({pixPending.length})</Button>
            )}
          </div>
        </div>

        <Field label="Título"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Ative seu Pix para repasse" /></Field>
        <Field label="Mensagem"><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} /></Field>
        {link && (
          <p className="text-sm text-brand-muted">
            Ao tocar no aviso, abre: <b>{link}</b>{' '}
            <button type="button" className="font-bold text-brand-orange" onClick={() => setLink(null)}>remover destino</button>
          </p>
        )}

        {audience !== 'merchants' && couriers && couriers.length > 0 && (
          <Field label={`Motoboys que recebem (${courierCount} de ${couriers.length})`}>
            <div className="max-h-64 divide-y divide-black/5 overflow-y-auto rounded-2xl border border-black/10">
              {couriers.map((c) => {
                const checked = !selected || selected.has(c.id);
                return (
                  <label key={c.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                    <input type="checkbox" checked={checked} onChange={() => toggle(c.id)} className="h-5 w-5 accent-[#FF5A00]" />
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
