import { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, FileText, Unlock, XCircle } from 'lucide-react';
import { Avatar } from '@/components/layout';
import { Alert, Badge, Button, Chips, Field, Input, Sheet, Skeleton, Textarea } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSignedUrl } from '@/lib/storage';
import { brl, dateTime, maskCPF, maskPhone } from '@/lib/format';
import { AdminPage } from './AdminLayout';

interface P { id: string; full_name: string; email: string | null; phone: string | null; cpf: string | null; created_at: string; blocked_at: string | null; blocked_reason: string | null; avatar_path: string | null }

function BlockButton({ p, onDone }: { p: P; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (blocked: boolean) => {
    setBusy(true); setErr(null);
    try { await apiPost(`/admin/users/${p.id}/block`, { blocked, reason: blocked ? reason : null }); setOpen(false); onDone(); }
    catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  if (p.blocked_at) return <Button variant="outline" size="sm" loading={busy} onClick={() => run(false)}><Unlock className="h-4 w-4" />Desbloquear</Button>;
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}><Ban className="h-4 w-4" />Bloquear</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title={`Bloquear ${p.full_name}`}>
        <p className="text-sm text-brand-muted">A pessoa perde o acesso às operações até ser desbloqueada. O motivo aparece para ela.</p>
        <Field label="Motivo" className="mt-4"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
        {err && <div className="mt-3"><Alert tone="red">{err}</Alert></div>}
        <Button variant="danger" block className="mt-4" loading={busy} disabled={reason.trim().length < 3} onClick={() => run(true)}>Confirmar bloqueio</Button>
      </Sheet>
    </>
  );
}

// ======================= MOTOBOYS
interface CourierRow {
  id: string; approval_status: string; approval_notes: string | null; is_online: boolean; pix_key_type: string | null; pix_key: string | null; created_at: string;
  profile: P; vehicle: { brand: string; model: string; year: number; color: string; plate: string } | null;
  wallet: { available_cents: number; pending_cents: number } | null;
}
const APPROVAL: Record<string, { label: string; tone: 'green' | 'yellow' | 'red' | 'gray' }> = {
  approved: { label: 'Aprovado', tone: 'green' }, in_review: { label: 'Em análise', tone: 'yellow' }, pending: { label: 'Cadastro incompleto', tone: 'gray' }, rejected: { label: 'Reprovado', tone: 'red' },
};

function DocLink({ path, label }: { path: string; label: string }) {
  const url = useSignedUrl('courier-documents', path);
  return url ? <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-xl bg-brand-bg p-3 text-sm font-medium hover:bg-orange-50"><FileText className="h-4 w-4 text-brand-orange" />{label}</a>
    : <span className="rounded-xl bg-brand-bg p-3 text-sm text-brand-muted">{label}…</span>;
}

function CourierSheet({ c, onClose, onDone }: { c: CourierRow | null; onClose: () => void; onDone: () => void }) {
  const [docs, setDocs] = useState<{ doc_type: string; storage_path: string; cnh_expires_at: string | null; created_at: string }[]>([]);
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const avatar = useSignedUrl('avatars', c?.profile.avatar_path);
  useEffect(() => {
    if (!c) return;
    setNotes(''); setErr(null);
    apiGet<{ documents: typeof docs }>(`/admin/couriers/${c.id}/documents`).then((r) => setDocs(r.documents ?? [])).catch(() => setDocs([]));
  }, [c]);
  if (!c) return null;
  const decide = async (status: 'approved' | 'rejected') => {
    setBusy(true); setErr(null);
    try { await apiPost(`/admin/couriers/${c.id}/decision`, { status, notes: notes || null }); onDone(); onClose(); }
    catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const label: Record<string, string> = { cnh: 'CNH', vehicle_document: 'Documento do veículo (CRLV)', selfie: 'Selfie de identificação' };
  const cnh = docs.find((d) => d.doc_type === 'cnh');
  return (
    <Sheet open={!!c} onClose={onClose} title="Motoboy" full>
      <div className="flex items-center gap-3">
        <Avatar url={avatar} name={c.profile.full_name} size={64} />
        <div><p className="text-lg font-bold">{c.profile.full_name}</p><Badge tone={APPROVAL[c.approval_status].tone}>{APPROVAL[c.approval_status].label}</Badge></div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
        <Info k="CPF" v={c.profile.cpf ? maskCPF(c.profile.cpf) : '—'} />
        <Info k="WhatsApp" v={c.profile.phone ? maskPhone(c.profile.phone) : '—'} />
        <Info k="E-mail" v={c.profile.email ?? '—'} />
        <Info k="Cadastro" v={dateTime(c.created_at)} />
        <Info k="Moto" v={c.vehicle ? `${c.vehicle.brand} ${c.vehicle.model} ${c.vehicle.year} · ${c.vehicle.color}` : '—'} />
        <Info k="Placa" v={c.vehicle?.plate ?? '—'} />
        <Info k="Pix" v={c.pix_key ? `${c.pix_key_type?.toUpperCase()} ${c.pix_key}` : '—'} />
        <Info k="CNH válida até" v={cnh?.cnh_expires_at ? new Date(cnh.cnh_expires_at + 'T12:00').toLocaleDateString('pt-BR') : '—'} />
        <Info k="Saldo disponível" v={brl(c.wallet?.available_cents)} />
        <Info k="Saldo pendente" v={brl(c.wallet?.pending_cents)} />
      </div>
      <h3 className="mb-2 mt-5 font-bold">Documentos (links temporários)</h3>
      <div className="grid gap-2">{docs.length ? docs.map((d) => <DocLink key={d.storage_path} path={d.storage_path} label={`${label[d.doc_type] ?? d.doc_type} · ${dateTime(d.created_at)}`} />) : <p className="text-sm text-brand-muted">Nenhum documento enviado.</p>}</div>
      {c.approval_notes && <div className="mt-4"><Alert tone="gray">Observação anterior: {c.approval_notes}</Alert></div>}
      <div className="mt-5 space-y-3">
          <Field label="Observação (obrigatória para reprovar)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} /></Field>
          {err && <Alert tone="red">{err}</Alert>}
          <div className="grid grid-cols-2 gap-3">
            <Button variant="danger" loading={busy} onClick={() => decide('rejected')}><XCircle className="h-4 w-4" />Reprovar</Button>
            <Button loading={busy} disabled={c.approval_status === 'approved'} onClick={() => decide('approved')}><CheckCircle2 className="h-4 w-4" />Aprovar</Button>
          </div>
      </div>
      <div className="mt-4 flex justify-end"><BlockButton p={c.profile} onDone={() => { onDone(); onClose(); }} /></div>
    </Sheet>
  );
}

function Info({ k, v }: { k: string; v: string }) {
  return <div className="rounded-xl bg-brand-bg p-2.5"><p className="text-[11px] text-brand-muted">{k}</p><p className="truncate font-medium">{v}</p></div>;
}

export function AdminCouriers() {
  const [rows, setRows] = useState<CourierRow[] | null>(null);
  const [filter, setFilter] = useState<'in_review' | 'approved' | 'rejected' | 'pending' | 'all'>('in_review');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<CourierRow | null>(null);
  const load = useCallback(() => {
    apiGet<{ couriers: CourierRow[] }>('/admin/couriers').then((r) => setRows(r.couriers ?? [])).catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);
  const list = useMemo(() => (rows ?? []).filter((r) => (filter === 'all' || r.approval_status === filter)
    && (!q || [r.profile.full_name, r.profile.email ?? '', r.profile.cpf ?? '', r.vehicle?.plate ?? ''].some((x) => x.toLowerCase().includes(q.toLowerCase())))), [rows, filter, q]);
  const count = (s: string) => (rows ?? []).filter((r) => r.approval_status === s).length;
  return (
    <AdminPage title="Motoboys" subtitle={`${rows?.length ?? 0} cadastrados`}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <Input placeholder="Buscar por nome, e-mail, CPF ou placa" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-sm" />
        <div className="no-scrollbar overflow-x-auto"><Chips value={filter} onChange={setFilter} options={[
          { value: 'in_review', label: `Em análise (${count('in_review')})` }, { value: 'approved', label: `Aprovados (${count('approved')})` },
          { value: 'rejected', label: 'Reprovados' }, { value: 'pending', label: 'Incompletos' }, { value: 'all', label: 'Todos' },
        ]} /></div>
      </div>
      <div className="card mt-4 divide-y divide-black/5 p-2">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum motoboy neste filtro.</p> : list.map((r) => (
          <button key={r.id} onClick={() => setSel(r)} className="flex w-full items-center gap-3 p-3 text-left hover:bg-brand-bg">
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{r.profile.full_name} {r.profile.blocked_at && <Badge tone="red">Bloqueado</Badge>}</p>
              <p className="truncate text-xs text-brand-muted">{r.profile.email} · {r.vehicle?.plate ?? 'sem moto'} · desde {dateTime(r.created_at)}</p>
            </div>
            {r.is_online && <Badge tone="green">Online</Badge>}
            <Badge tone={APPROVAL[r.approval_status].tone}>{APPROVAL[r.approval_status].label}</Badge>
          </button>
        ))}
      </div>
      <CourierSheet c={sel} onClose={() => setSel(null)} onDone={load} />
    </AdminPage>
  );
}

// ======================= LOJISTAS
interface MerchantRow {
  id: string; trade_name: string; legal_name: string | null; cnpj: string | null; segment: string | null; business_phone: string | null; created_at: string;
  profile: P; address: { street: string; number: string; district: string; city: string; state: string } | null;
  deliveries_done: number; deliveries_total_cents: number;
}
export function AdminMerchants() {
  const [rows, setRows] = useState<MerchantRow[] | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<MerchantRow | null>(null);
  const load = useCallback(() => {
    apiGet<{ merchants: MerchantRow[] }>('/admin/merchants').then((r) => setRows(r.merchants ?? [])).catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);
  const list = (rows ?? []).filter((r) => !q || [r.trade_name, r.profile.full_name, r.profile.email ?? '', r.cnpj ?? ''].some((x) => x.toLowerCase().includes(q.toLowerCase())));
  const addr = sel?.address;
  return (
    <AdminPage title="Lojistas" subtitle={`${rows?.length ?? 0} cadastrados`}>
      <Input placeholder="Buscar por estabelecimento, responsável, e-mail ou CNPJ" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-md" />
      <div className="card mt-4 divide-y divide-black/5 p-2">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum lojista encontrado.</p> : list.map((r) => (
          <button key={r.id} onClick={() => setSel(r)} className="flex w-full items-center gap-3 p-3 text-left hover:bg-brand-bg">
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{r.trade_name} {r.profile.blocked_at && <Badge tone="red">Bloqueado</Badge>}</p>
              <p className="truncate text-xs text-brand-muted">{r.profile.full_name} · {r.segment ?? 'sem segmento'} · {r.address?.city ?? 'sem endereço'}</p>
            </div>
            <span className="text-xs text-brand-muted">{dateTime(r.created_at)}</span>
          </button>
        ))}
      </div>
      <Sheet open={!!sel} onClose={() => setSel(null)} title={sel?.trade_name}>
        {sel && (
          <>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Info k="Responsável" v={sel.profile.full_name} />
              <Info k="E-mail" v={sel.profile.email ?? '—'} />
              <Info k="WhatsApp" v={sel.profile.phone ? maskPhone(sel.profile.phone) : '—'} />
              <Info k="Telefone comercial" v={sel.business_phone ? maskPhone(sel.business_phone) : '—'} />
              <Info k="CNPJ" v={sel.cnpj ?? '—'} />
              <Info k="Segmento" v={sel.segment ?? '—'} />
              <Info k="Entregas concluídas" v={String(sel.deliveries_done)} />
              <Info k="Total em entregas" v={brl(sel.deliveries_total_cents)} />
            </div>
            <p className="mt-3 rounded-xl bg-brand-bg p-3 text-sm">{addr ? `${addr.street}, ${addr.number} - ${addr.district}, ${addr.city}/${addr.state}` : 'Sem endereço de coleta'}</p>
            {sel.profile.blocked_at && <div className="mt-3"><Alert tone="red">Bloqueado: {sel.profile.blocked_reason}</Alert></div>}
            <div className="mt-4 flex justify-end"><BlockButton p={sel.profile} onDone={() => { load(); setSel(null); }} /></div>
          </>
        )}
      </Sheet>
    </AdminPage>
  );
}

