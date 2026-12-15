import { useState } from 'react';
import { Megaphone } from 'lucide-react';
import { Alert, Button, Chips, Field, Input, Textarea } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { AdminPage } from './AdminLayout';

// ======================= AVISOS
export function AdminBroadcast() {
  const [audience, setAudience] = useState<'merchants' | 'couriers' | 'all'>('couriers');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const label = { merchants: 'todos os lojistas', couriers: 'todos os motoboys', all: 'todos os lojistas e motoboys' }[audience];
    if (!confirm(`Enviar este aviso para ${label}?`)) return;
    setBusy(true); setMsg(null);
    try { const r = await apiPost<{ recipients: number }>('/admin/broadcast', { audience, title, body }); setMsg({ tone: 'green', text: `Aviso enviado para ${r.recipients} pessoa(s).` }); setTitle(''); setBody(''); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  return (
    <AdminPage title="Avisos" subtitle="Vai para a central de notificações e por push para quem ativou.">
      <div className="card max-w-2xl space-y-4 p-5 md:p-7">
        <Field label="Para quem"><Chips value={audience} onChange={setAudience} options={[{ value: 'couriers', label: 'Motoboys' }, { value: 'merchants', label: 'Lojistas' }, { value: 'all', label: 'Todos' }]} /></Field>
        <Field label="Título"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Horário de funcionamento" /></Field>
        <Field label="Mensagem"><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} /></Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button size="lg" loading={busy} disabled={title.trim().length < 3 || body.trim().length < 3} onClick={send}><Megaphone className="h-4 w-4" />Enviar aviso</Button>
      </div>
    </AdminPage>
  );
}
