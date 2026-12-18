import type { FormEvent } from 'react';
import { useAdmin } from '@/hooks/useAdmin';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileText, RefreshCcw, X, XCircle } from 'lucide-react';
import { Avatar } from '@/components/layout';
import { Alert, Badge, Button, Chips, Field, Input, Sheet, Skeleton, Textarea } from '@/components/ui';
import { api, apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSignedUrl } from '@/lib/storage';
import { brl, dateTime, maskCPF, maskPhone } from '@/lib/format';
import { AdminPage } from './AdminLayout';
import { Pagination, usePagination } from '@/components/Pagination';

interface P { is_test_account?: boolean; suspended_until?: string; banned_at?: string; birth_date?:string; has_access?:boolean; has_device?:boolean; id: string; full_name: string; email: string | null; phone: string | null; cpf: string | null; created_at: string; blocked_at: string | null; blocked_reason: string | null; avatar_path: string | null }

type Kind = 'merchant' | 'courier';
const actions = { edit:'Editar', suspend:'Suspender', ban:'Banir', restore:'Reativar', delete:'Excluir' };
type Action = keyof typeof actions;
function statusLabel(p: P) {
  return p.banned_at ? 'Banido' : p.suspended_until ? 'Suspenso até ' + dateTime(p.suspended_until) : 'Bloqueado';
}
function Manage({ role, p, shop, onDone }: { role: Kind; p?: P; shop?: MerchantRow; onDone: () => void }) {
  const { info } = useAdmin();
  const [mode, setMode] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!info?.is_superadmin || !info.active) return null;
  const title = role === 'merchant' ? 'Adicionar loja' : 'Adicionar motoboy';
  function choose(a: Action | null) { setErr(''); setMode(a); }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !mode) return;
    const form = new FormData(e.currentTarget);
    const value = (k:string) => String(form.get(k) ?? '').trim();
    const digits = (k:string) => value(k).replace(/\D/g,'');
    setBusy(true); setErr('');
    try {
      if (mode === 'edit') {
        const data = { role, full_name:value('name'), email:value('email'), phone:digits('phone'),
          cpf:digits('cpf') || undefined, birth_date:value('birth') || undefined,
          trade_name:value('trade') || undefined, cnpj:digits('cnpj') || undefined };
        if (p) await apiPost('/admin/people/'+p.id+'/edit',data);
        else await apiPost('/admin/people',{data,password:form.get('password')});
      } else if (p) {
        await apiPost('/admin/people/'+p.id+'/access',{role,action:mode,reason:value('reason'),
          confirm:value('confirm'),until:mode==='suspend'?new Date(value('until')).toISOString():undefined});
      }
      choose(null); onDone();
    } catch (error) { setErr(error instanceof Error ? error.message : errorMessage(error)); }
    finally { setBusy(false); }
  }
  const form = mode && <form onSubmit={submit} className="mt-4 grid gap-3 rounded-2xl border p-4">
    <h3 className="font-semibold">{p ? actions[mode]+' · '+p.full_name : title}</h3>
    {mode==='edit' ? <>
      {role==='merchant' && <>
        <Field label="Nome da loja"><Input name="trade" required minLength={2} defaultValue={shop?.trade_name} /></Field>
        <Field label="CNPJ"><Input name="cnpj" inputMode="numeric" defaultValue={shop?.cnpj ?? ''} /></Field>
      </>}
      <Field label={role==='merchant'?'Nome do responsável':'Nome completo'}><Input name="name" required minLength={3} defaultValue={p?.full_name} /></Field>
      <Field label="Telefone com DDD"><Input name="phone" required type="tel" defaultValue={p?.phone ?? ''} /></Field>
      <Field label="CPF"><Input name="cpf" inputMode="numeric" required={role==='courier'} defaultValue={p?.cpf ?? ''} /></Field>
      {role==='courier' && <Field label="Nascimento"><Input name="birth" type="date" defaultValue={p?.birth_date?.slice(0,10)} /></Field>}
      <Field label="E-mail de acesso"><Input name="email" required type="email" defaultValue={p?.email ?? ''} /></Field>
      {!p && <Field label="Senha inicial (mínimo de 10 caracteres com letras e números)"><Input name="password" type="password" autoComplete="new-password" required minLength={10} /></Field>}
      {!p && <p className="text-sm text-brand-muted">{role==='merchant'?'O lojista completa o endereço de coleta no app.':'O motoboy ainda precisa completar o cadastro e passar pela aprovação.'}</p>}
    </> : <>
      {mode==='suspend' && <Field label="Suspender até (horário local)"><Input name="until" type="datetime-local" required /></Field>}
      {mode==='ban' && <Alert tone="red">Bloqueio sem prazo, até reativação ou exclusão. {role==='courier' && (p?.has_access ?
        'O último IP será bloqueado, inclusive para outras pessoas na mesma rede. '+(p.has_device?'O último navegador identificado também será bloqueado.':'Nenhum navegador identificado.') :
        'Sem acesso registrado. Só a conta será bloqueada.')}</Alert>}
      {(mode==='suspend'||mode==='ban') && <Field label="Motivo"><Textarea name="reason" required minLength={3} maxLength={300} /></Field>}
      {mode==='delete' && <><Alert tone="red">A exclusão é irreversível. Remove as restrições desta conta e permite novo cadastro. O histórico de entregas é preservado.</Alert>
        <Field label="Digite EXCLUIR para confirmar"><Input name="confirm" required pattern="EXCLUIR" autoComplete="off" /></Field></>}
      {mode==='restore' && <p>Permitir o acesso novamente?</p>}
    </>}
    {err && <Alert tone="red">{err}</Alert>}
    <Button type="submit" loading={busy} {...(mode==='delete'||mode==='ban'?{variant:'danger' as const}:{})}>{mode==='edit'?'Salvar cadastro':'Confirmar'}</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>choose(null)}>Cancelar</Button>
  </form>;
  if (!p) return <><Button size="sm" onClick={()=>choose('edit')}>{title}</Button>
    <Sheet open={!!mode} onClose={()=>{if(!busy) choose(null);}} title="Novo cadastro">{form}</Sheet></>;
  return <div className="w-full space-y-3">
    {p.blocked_at && <Alert tone="red">{statusLabel(p)} · {p.blocked_reason}</Alert>}
    {!mode && <div className="flex flex-wrap gap-2">{(Object.keys(actions) as Action[]).filter(a=>
      a==='restore'?!!p.blocked_at:a==='ban'||a==='suspend'?!p.banned_at:true).map(a=>
        <Button key={a} size="sm" variant={a==='delete'?'danger':'outline'} onClick={()=>choose(a)}>{actions[a]}</Button>)}</div>}
    {form}
  </div>;
}


/** Conta de teste do dono: só superadmin marca/desmarca (um toque).
 *  Dispensa aprovação/documento pendente para testar o sistema. */
function TestAccountToggle({ p, onDone }: { p: P; onDone: () => void }) {
  const { info } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!info?.is_superadmin || !info.active) return null;
  const marked = !!p.is_test_account;
  async function toggle() {
    if (busy) return;
    setBusy(true); setErr('');
    try { await apiPost('/admin/people/' + p.id + '/test-account', { is_test_account: !marked }); onDone(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <div className="mt-4 rounded-2xl border border-dashed p-3">
    <div className="flex flex-wrap items-center gap-2">
      <p className="font-semibold">Conta de teste</p>
      {marked && <Badge tone="yellow">Conta de teste</Badge>}
    </div>
    <p className="mt-1 text-sm text-brand-muted">{marked
      ? 'Sem aprovação obrigatória: usa o sistema para testar, mesmo com documento pendente.'
      : 'Marcar dispensa a aprovação e o documento pendente desta conta, só para testar o sistema.'}</p>
    {err && <Alert tone="red">{err}</Alert>}
    <Button size="sm" variant="outline" loading={busy} onClick={toggle} className="mt-2">
      {marked ? 'Desmarcar conta de teste' : 'Marcar como conta de teste'}</Button>
  </div>;
}

interface CourierRow {
  id: string; approval_status: string; approval_notes: string | null; is_online: boolean; pix_key_type: string | null; pix_key: string | null; created_at: string;
  woovi_subaccount_status?: string | null;
  profile: P; vehicle: { brand: string; model: string; year: number; color: string; plate: string } | null;
  wallet: { available_cents: number; pending_cents: number } | null;
}
const APPROVAL: Record<string, { label: string; tone: 'green' | 'yellow' | 'red' | 'gray' }> = {
  approved: { label: 'Aprovado', tone: 'green' }, in_review: { label: 'Em análise', tone: 'yellow' }, pending: { label: 'Cadastro incompleto', tone: 'gray' }, rejected: { label: 'Reprovado', tone: 'red' },
};


/** Botão "Substituir" — envia arquivo novo para o endpoint admin de troca. */
function ReplaceFile({ endpoint, accept, label = 'Substituir', onDone }: {
  endpoint: string; accept: string; label?: string; onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function pick(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true); setErr('');
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      await api(endpoint, { method: 'POST', formData: form });
      onDone();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <label className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-black/10 px-3 py-2 text-sm font-medium hover:bg-brand-bg ${busy ? 'pointer-events-none opacity-50' : ''}`}>
        <RefreshCcw className="h-4 w-4 text-brand-orange" />{busy ? 'Enviando…' : label}
        <input type="file" accept={accept} className="hidden" disabled={busy}
          onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {err && <span className="text-xs text-red-600">{err}</span>}
    </span>
  );
}

interface GalleryFile {
  bucket: string; path: string; label: string; date?: string | null; mime?: string | null;
  replaceEndpoint?: string; accept?: string; onReplaced?: () => void;
}

/** Miniatura clicável: imagem abre grande na tela; PDF abre em nova aba. */
function FileCard({ f }: { f: GalleryFile }) {
  const url = useSignedUrl(f.bucket, f.path);
  const [open, setOpen] = useState(false);
  const isPdf = f.mime === 'application/pdf' || f.path.toLowerCase().endsWith('.pdf');
  return (
    <div className="overflow-hidden rounded-2xl border border-black/5 bg-brand-bg">
      <button type="button" disabled={!url} onClick={() => { if (!url) return; if (isPdf) window.open(url, '_blank', 'noopener'); else setOpen(true); }}
        className="block w-full" aria-label={`Ver ${f.label}`}>
        {url && !isPdf
          ? <img src={url} alt={f.label} className="h-36 w-full object-cover" loading="lazy" />
          : <span className="grid h-36 w-full place-items-center text-brand-muted">
              <FileText className="h-10 w-10 text-brand-orange" />
              <span className="text-xs">{url ? (isPdf ? 'PDF — toque para abrir' : '') : 'Carregando…'}</span>
            </span>}
      </button>
      <div className="space-y-2 p-3">
        <p className="text-sm font-medium leading-tight">{f.label}</p>
        {f.date && <p className="text-xs text-brand-muted">Enviado em {dateTime(f.date)}</p>}
        {f.replaceEndpoint && <ReplaceFile endpoint={f.replaceEndpoint}
          accept={f.accept ?? 'image/jpeg,image/png,image/webp,application/pdf'}
          onDone={() => f.onReplaced?.()} />}
      </div>
      {open && url && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/85 p-4" role="dialog" aria-label={f.label}
          onClick={() => setOpen(false)}>
          <button type="button" aria-label="Fechar" className="absolute right-4 top-4 grid h-10 w-10 place-items-center rounded-full bg-white/15 text-white">
            <X className="h-5 w-5" />
          </button>
          <figure className="max-h-full" onClick={(e) => e.stopPropagation()}>
            <img src={url} alt={f.label} className="max-h-[85dvh] w-auto max-w-full rounded-xl object-contain" />
            <figcaption className="mt-2 text-center text-sm text-white">{f.label}</figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}

function MissingFileCard({ label, replaceEndpoint, accept, onReplaced }: {
  label: string; replaceEndpoint: string; accept?: string; onReplaced?: () => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-dashed border-black/10 bg-brand-bg">
      <div className="grid h-36 w-full place-items-center text-sm text-brand-muted">Não enviado</div>
      <div className="space-y-2 p-3">
        <p className="text-sm font-medium leading-tight">{label}</p>
        <ReplaceFile endpoint={replaceEndpoint} label="Enviar"
          accept={accept ?? 'image/jpeg,image/png,image/webp,application/pdf'}
          onDone={() => onReplaced?.()} />
      </div>
    </div>
  );
}

function CourierPix({ courierId, cpf, fullName, onDone }: { courierId: string; cpf: string | null; fullName: string; onDone: () => void }) {
  const { info } = useAdmin();
  const [requests, setRequests] = useState<{ id: string; message: string; status: string; created_at: string }[]>([]);
  const [key, setKey] = useState(cpf ?? '');
  const [holder, setHolder] = useState(fullName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    apiGet<{ requests: typeof requests }>(`/admin/couriers/${courierId}/pix`)
      .then((r) => setRequests(r.requests ?? [])).catch(() => setRequests([]));
  }, [courierId]);
  useEffect(load, [load]);
  const pending = requests.filter((r) => r.status === 'pending');
  return (
    <div className="mt-5">
      <h3 className="font-bold">Chave Pix (CPF do motoboy)</h3>
      {pending.length > 0 && (
        <div className="mt-2 space-y-2">
          {pending.map((r) => (
            <Alert key={r.id} tone="gray">Solicitação de alteração ({dateTime(r.created_at)}): {r.message}</Alert>
          ))}
        </div>
      )}
      {info?.is_superadmin ? (
        <div className="mt-3 grid gap-2">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Chave Pix (CPF)"><Input value={key} onChange={(e) => setKey(e.target.value)} /></Field>
            <Field label="Titular"><Input value={holder} onChange={(e) => setHolder(e.target.value)} /></Field>
          </div>
          <p className="text-xs text-brand-muted">Precisa ser o CPF válido do cadastro, com titular igual ao nome cadastrado. Salvar encerra as solicitações pendentes.</p>
          {error && <Alert tone="red">{error}</Alert>}
          <Button disabled={busy} onClick={async () => {
            setBusy(true); setError('');
            try { await apiPut(`/admin/couriers/${courierId}/pix`, { key, holder }); load(); onDone(); }
            catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
          }}>Salvar chave Pix</Button>
        </div>
      ) : <p className="mt-2 text-sm text-brand-muted">Somente o Super Admin altera a chave Pix do motoboy.</p>}
    </div>
  );
}

function CourierSheet({ c, onClose, onDone }: { c: CourierRow | null; onClose: () => void; onDone: () => void }) {
  const [docs, setDocs] = useState<{ doc_type: string; storage_path: string; cnh_expires_at: string | null; created_at: string; mime?: string | null }[]>([]);
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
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
  const label: Record<string, string> = { cnh: 'CNH', vehicle_document: 'Documento do veículo (CRLV)', selfie: 'Selfie segurando a CNH' };
  const cnh = docs.find((d) => d.doc_type === 'cnh');
  const docTypes = new Set(docs.map((d) => d.doc_type)).size;
  const cnhDate = cnh?.cnh_expires_at ? new Date(String(cnh.cnh_expires_at).slice(0, 10) + 'T12:00') : null;
  const cnhValid = !!cnhDate && Number.isFinite(cnhDate.getTime())
    && String(cnh?.cnh_expires_at).slice(0, 10) >= new Date().toLocaleDateString('sv-SE');
  const canApprove = c.approval_status !== 'approved' && docTypes >= 3 && cnhValid;
  const approveBlock = c.approval_status === 'approved' ? 'Motoboy já aprovado.'
    : docTypes < 3 ? `Faltam documentos: ${docTypes} de 3 enviados (CNH, CRLV e selfie).`
    : !cnhValid ? 'CNH ausente ou vencida — peça uma CNH válida antes de aprovar.'
    : null;
  const checklist: { label: string; ok: boolean }[] = [
    { label: `Status: ${APPROVAL[c.approval_status].label}`, ok: c.approval_status === 'in_review' || c.approval_status === 'approved' },
    { label: `Documentos: ${docTypes} de 3 (CNH, CRLV, selfie)`, ok: docTypes >= 3 },
    { label: cnhValid ? 'CNH válida' : 'CNH ausente ou vencida', ok: cnhValid },
    { label: c.vehicle ? `Veículo: ${c.vehicle.brand} ${c.vehicle.model} · ${c.vehicle.plate}` : 'Veículo: moto/placa não cadastradas', ok: !!c.vehicle },
    { label: c.pix_key ? 'Chave Pix cadastrada' : 'Chave Pix não cadastrada', ok: !!c.pix_key },
    { label: c.profile.avatar_path ? 'Foto de perfil enviada' : 'Foto de perfil não enviada', ok: !!c.profile.avatar_path },
  ];
  return (
    <Sheet open={!!c} onClose={onClose} title="Motoboy" full>
      <div className="flex items-center gap-3">
        <Avatar url={avatar} name={c.profile.full_name} size={64} />
        <div><p className="text-lg font-bold">{c.profile.full_name}</p><span className="flex flex-wrap gap-1"><Badge tone={APPROVAL[c.approval_status].tone}>{APPROVAL[c.approval_status].label}</Badge>{c.profile.is_test_account && <Badge tone="yellow">Conta de teste</Badge>}</span></div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
        <Info k="CPF (mascarado)" v={c.profile.cpf ? (c.profile.cpf.includes('*') ? c.profile.cpf : maskCPF(c.profile.cpf)) : '—'} />
        <Info k="WhatsApp" v={c.profile.phone ? maskPhone(c.profile.phone) : '—'} />
        <Info k="E-mail" v={c.profile.email ?? '—'} />
        <Info k="Cadastro" v={dateTime(c.created_at)} />
        <Info k="Moto" v={c.vehicle ? `${c.vehicle.brand} ${c.vehicle.model} ${c.vehicle.year} · ${c.vehicle.color}` : '—'} />
        <Info k="Placa" v={c.vehicle?.plate ?? '—'} />
        <Info k="Pix" v={c.pix_key ? `Pix ativo · ${c.pix_key_type?.toUpperCase()} ${c.pix_key}` : 'Pix pendente — sem chave cadastrada'} />
        <Info k="Subconta Woovi" v={{
          ativa: 'Ativa', pendente: 'Pendente', processando: 'Criando…',
          erro: 'Erro — retry em Repasses', revisao: 'Em revisão (chave trocada)',
          desativada: 'Desativada',
        }[c.woovi_subaccount_status ?? ''] ?? 'Ainda não criada'} />
        <Info k="CNH válida até" v={cnhDate && Number.isFinite(cnhDate.getTime()) ? cnhDate.toLocaleDateString('pt-BR') : 'não informada'} />
        <Info k="Saldo disponível" v={brl(c.wallet?.available_cents)} />
      </div>
      <CourierPix key={`pix-${c.id}`} courierId={c.id} cpf={c.profile.cpf} fullName={c.profile.full_name} onDone={onDone} />
      <h3 className="mb-2 mt-5 font-bold">Fotos e documentos enviados</h3>
      <div className="grid grid-cols-2 gap-3">
        {c.profile.avatar_path
          ? <FileCard f={{ bucket: 'avatars', path: c.profile.avatar_path, label: 'Foto de perfil',
              replaceEndpoint: `/admin/people/${c.profile.id}/avatar/replace`,
              accept: 'image/jpeg,image/png,image/webp', onReplaced: onDone }} />
          : <MissingFileCard label="Foto de perfil" replaceEndpoint={`/admin/people/${c.profile.id}/avatar/replace`}
              accept="image/jpeg,image/png,image/webp" onReplaced={onDone} />}
        {docs.map((d) => (
          <FileCard key={d.storage_path} f={{ bucket: 'courier-documents', path: d.storage_path,
            label: label[d.doc_type] ?? d.doc_type, date: d.created_at, mime: d.mime,
            replaceEndpoint: `/admin/couriers/${c.id}/documents/${d.doc_type}/replace`,
            onReplaced: () => apiGet<{ documents: typeof docs }>(`/admin/couriers/${c.id}/documents`).then((r) => setDocs(r.documents ?? [])).catch(() => undefined) }} />
        ))}
        {(['cnh', 'vehicle_document', 'selfie'] as const).filter((t) => !docs.some((d) => d.doc_type === t)).map((t) => (
          <MissingFileCard key={t} label={label[t]} replaceEndpoint={`/admin/couriers/${c.id}/documents/${t}/replace`}
            onReplaced={() => apiGet<{ documents: typeof docs }>(`/admin/couriers/${c.id}/documents`).then((r) => setDocs(r.documents ?? [])).catch(() => undefined)} />
        ))}
      </div>
      {c.approval_notes && <div className="mt-4"><Alert tone="gray">Observação anterior: {c.approval_notes}</Alert></div>}
      <div className="mt-5 rounded-2xl border border-black/5 bg-brand-bg p-3">
        <h3 className="font-bold">Checklist de aprovação</h3>
        <ul className="mt-2 space-y-1.5 text-sm">
          {checklist.map((item) => (
            <li key={item.label} className="flex items-center gap-2">
              {item.ok
                ? <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
                : <XCircle className="h-4 w-4 shrink-0 text-red-500" />}
              <span className={item.ok ? '' : 'font-medium'}>{item.label}</span>
            </li>
          ))}
        </ul>
        {c.approval_status === 'pending' && canApprove && (
          <p className="mt-2 text-sm text-brand-muted">Cadastro incompleto, mas documentos e CNH estão ok: você pode aprovar direto daqui, sem esperar o motoboy completar o cadastro.</p>
        )}
        {approveBlock && <p className="mt-2 text-sm font-medium text-red-600">Aprovar bloqueado: {approveBlock}</p>}
      </div>
      <div className="mt-5 space-y-3">
          <Field label="Observação (obrigatória para reprovar)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} /></Field>
          {err && <Alert tone="red">{err}</Alert>}
          {confirmApprove ? (
            <div className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-3">
              <p className="text-sm font-medium">Aprovar mesmo sem moto/placa cadastradas? O motoboy fica aprovado e pode ficar online; peça para ele cadastrar o veículo no app.</p>
              <div className="grid grid-cols-2 gap-3">
                <Button variant="outline" disabled={busy} onClick={() => setConfirmApprove(false)}>Voltar</Button>
                <Button loading={busy} onClick={() => decide('approved')}><CheckCircle2 className="h-4 w-4" />Aprovar mesmo assim</Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <Button variant="danger" loading={busy} onClick={() => decide('rejected')}><XCircle className="h-4 w-4" />Reprovar</Button>
              <Button loading={busy} disabled={!canApprove} onClick={() => (c.vehicle ? decide('approved') : setConfirmApprove(true))}><CheckCircle2 className="h-4 w-4" />Aprovar</Button>
            </div>
          )}
      </div>
      <TestAccountToggle p={c.profile} onDone={onDone} />
      <div className="mt-4 flex justify-end"><Manage role="courier" p={c.profile} onDone={() => { onDone(); onClose(); }} /></div>
    </Sheet>
  );
}

function Info({ k, v }: { k: string; v: string }) {
  return <div className="rounded-xl bg-brand-bg p-2.5"><p className="text-caption text-brand-muted">{k}</p><p className="truncate font-medium">{v}</p></div>;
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
  useEffect(() => { if (sel && rows) { const fresh = rows.find((r) => r.id === sel.id); if (fresh && fresh !== sel) setSel(fresh); } }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => (rows ?? []).filter((r) => (filter === 'all' || r.approval_status === filter)
    && (!q || [r.profile.full_name, r.profile.email ?? '', r.profile.cpf ?? '', r.vehicle?.plate ?? ''].some((x) => x.toLowerCase().includes(q.toLowerCase())))), [rows, filter, q]);
  const count = (s: string) => (rows ?? []).filter((r) => r.approval_status === s).length;
  return (
    <AdminPage actions={<Manage role="courier" onDone={load} />} title="Motoboys" subtitle={`${rows?.length ?? 0} cadastrados`}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <Input placeholder="Buscar por nome, e-mail, CPF ou placa" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-sm" />
        <div className="no-scrollbar overflow-x-auto"><Chips value={filter} onChange={setFilter} options={[
          { value: 'in_review', label: `Em análise (${count('in_review')})` }, { value: 'approved', label: `Aprovados (${count('approved')})` },
          { value: 'rejected', label: 'Reprovados' }, { value: 'pending', label: 'Incompletos' }, { value: 'all', label: 'Todos' },
        ]} /></div>
      </div>
      <div className="card mt-4 divide-y divide-black/5 p-2 xl:grid xl:grid-cols-2 xl:gap-x-4">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum motoboy neste filtro.</p> : list.map((r) => (
          <button key={r.id} onClick={() => setSel(r)} className="flex w-full items-center gap-3 p-3 text-left hover:bg-brand-bg">
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{r.profile.full_name} {r.profile.is_test_account && <Badge tone="yellow">Conta de teste</Badge>} {r.profile.blocked_at && <Badge tone="red">{statusLabel(r.profile)}</Badge>}</p>
              <p className="truncate text-xs text-brand-muted">{r.profile.email} · {r.vehicle?.plate ?? 'sem moto'} · desde {dateTime(r.created_at)}</p>
            </div>
            {r.is_online ? <Badge tone="green">Online</Badge> : r.approval_status === 'approved' ? <Badge tone="red">Offline</Badge> : null}
            {r.approval_status === 'approved' && (r.pix_key
              ? <Badge tone="green">Pix ativo</Badge>
              : <Badge tone="red">Pix pendente</Badge>)}
            {r.woovi_subaccount_status === 'ativa' && <Badge tone="green">Woovi ativa</Badge>}
            {r.woovi_subaccount_status && r.woovi_subaccount_status !== 'ativa'
              && <Badge tone="yellow">Woovi {r.woovi_subaccount_status}</Badge>}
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
  document_status:string; document_notes:string|null; document_revision:string;
  logo_path: string | null;
  id: string; trade_name: string; legal_name: string | null; cnpj: string | null; segment: string | null; what_sells: string | null; cnae_primary: string | null; cnae_primary_desc: string | null; cnae_secondary: {code:string;description:string}[] | null; cnae_status: string | null; storefront_path: string | null; business_phone: string | null; created_at: string;
  profile: P; address: { street: string; number: string; district: string; city: string; state: string } | null;
  deliveries_done: number; deliveries_total_cents: number;
}
const merchantLabels:Record<string,string>={registration:'CCMEI ou contrato social',cnpj:'Cartão CNPJ',address:'Comprovante de endereço',identity:'Documento do responsável',storefront:'Foto da fachada'};
const reviewStatus:Record<string,string>={pending:'Documentação pendente',in_review:'Em análise',approved:'Aprovada',rejected:'Reprovada'};
function StorefrontHero({shop,onReplaced}:{shop:MerchantRow;onReplaced:()=>void}){
  const url=useSignedUrl('merchant-documents',shop.storefront_path);
  return <div className="mt-4">
    <h3 className="mb-2 font-bold">Fachada e o que a loja vende</h3>
    {shop.storefront_path
      ? (url ? <img src={url} alt="Foto da fachada da loja" className="max-h-72 w-full rounded-2xl object-cover" />
             : <Skeleton className="h-48" />)
      : <MissingFileCard label="Foto da fachada" replaceEndpoint={`/admin/merchants/${shop.id}/documents/storefront/replace`}
          accept="image/jpeg,image/png,image/webp" onReplaced={onReplaced} />}
    <p className="mt-3 rounded-xl bg-brand-bg p-3 text-sm"><span className="font-semibold">O que vende: </span>{shop.what_sells?.trim() ? shop.what_sells : 'não informado'}</p>
  </div>;
}
function fmtCnae(code:string){return code.length===7?`${code.slice(0,4)}-${code[4]}/${code.slice(5)}`:code;}
function CnaeBlock({shop}:{shop:MerchantRow}){
  if(!shop.cnae_primary&&!shop.cnae_status) return null;
  return <div className="mt-3 rounded-xl bg-brand-bg p-3 text-sm">
    <p><span className="font-semibold">CNAE principal: </span>{shop.cnae_primary?`${fmtCnae(shop.cnae_primary)} — ${shop.cnae_primary_desc??''}`:'não consultado'}</p>
    {!!shop.cnae_secondary?.length&&<p className="mt-1"><span className="font-semibold">Secundários: </span>{shop.cnae_secondary.map(c=>`${fmtCnae(c.code)} ${c.description}`).join(' · ')}</p>}
    {shop.cnae_status==='flagged'&&<p className="mt-2 font-semibold text-red-600">Atenção: CNAE de entregas neste CNPJ — pela regra atual, loja assim não entra. Confira antes de aprovar.</p>}
    {shop.cnae_status==='unknown'&&<p className="mt-2 font-semibold text-red-600">CNAE não conferido (consulta falhou) — confira o cartão CNPJ antes de aprovar.</p>}
  </div>;
}

function ReviewShop({shop,done}:{shop:MerchantRow;done:()=>void}){
  const [docs,setDocs]=useState<{doc_type:string;storage_path:string;mime?:string|null;created_at?:string|null}[]>([]);
  const [notes,setNotes]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const loadDocs=()=>apiGet<{documents:typeof docs}>('/admin/merchants/'+shop.id+'/documents').then(r=>setDocs(r.documents)).catch(()=>setError('Erro ao carregar documentos.'));
  useEffect(()=>{ void loadDocs(); },[shop.id]);
  async function decide(status:string){
    setBusy(true);
    try{await apiPost('/admin/merchants/'+shop.id+'/decision',{status,notes,revision:shop.document_revision});done();}
    catch(e){setError(e instanceof Error?e.message:'Falha ao decidir.');}finally{setBusy(false);}
  }
  return <div className="my-4 grid gap-3">
    <h3 className="font-bold">Documentação · {reviewStatus[shop.document_status]}</h3>
    <div className="grid grid-cols-2 gap-3">
      {docs.filter(d=>d.doc_type!=='storefront').map(d=><FileCard key={d.doc_type} f={{ bucket:'merchant-documents', path:d.storage_path,
        label:merchantLabels[d.doc_type] ?? d.doc_type, date:d.created_at, mime:d.mime,
        replaceEndpoint:`/admin/merchants/${shop.id}/documents/${d.doc_type}/replace`, onReplaced:loadDocs }} />)}
      {Object.keys(merchantLabels).filter(t=>t!=='storefront'&&!docs.some(d=>d.doc_type===t)).map(t=>
        <MissingFileCard key={t} label={merchantLabels[t]}
          replaceEndpoint={`/admin/merchants/${shop.id}/documents/${t}/replace`} onReplaced={loadDocs} />)}
    </div>
    {shop.document_notes&&<p>{shop.document_notes}</p>}
    {error&&<Alert tone="red">{error}</Alert>}
    {shop.document_status==='in_review'&&<>
      <Field label="Motivo da reprovação"><Textarea value={notes} maxLength={300} onChange={e=>setNotes(e.target.value)}/></Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" disabled={busy||notes.trim().length<3} onClick={()=>decide('rejected')}>Reprovar</Button>
        <Button disabled={busy||docs.length<4} onClick={()=>decide('approved')}>Aprovar loja</Button>
      </div>
    </>}
  </div>;
}

interface CreditTx { id: string; kind: string; amount_cents: number; balance_after_cents: number; description: string | null; delivery_code: string | null; created_at: string }
function MerchantCredits({ shopId }: { shopId: string }) {
  const { info } = useAdmin();
  const [data, setData] = useState<{ balance_cents: number; transactions: CreditTx[] } | null>(null);
  const txPage = usePagination(data?.transactions ?? [], [shopId]);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingKey = useRef<string | null>(null);
  const load = useCallback(() => {
    apiGet<{ balance_cents: number; transactions: CreditTx[] }>(`/admin/merchants/${shopId}/credits`)
      .then(setData).catch(() => setData(null));
  }, [shopId]);
  useEffect(load, [load]);
  async function adjust(sign: 1 | -1) {
    const cents = Math.round(parseFloat(amount.replace(',', '.')) * 100);
    if (!cents || cents <= 0) { setError('Informe um valor válido.'); return; }
    setBusy(true); setError('');
    try {
      pendingKey.current ??= crypto.randomUUID();
      await apiPost(`/admin/merchants/${shopId}/credits`,
        { amount_cents: sign * cents, description: description.trim() || undefined },
        { headers: { 'Idempotency-Key': pendingKey.current } });
      pendingKey.current = null;
      setAmount(''); setDescription(''); load();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <div className="mt-5">
      <h3 className="font-bold">Créditos do app</h3>
      <div className="mt-2 flex items-center justify-between rounded-2xl bg-brand-black p-4 text-white">
        <span className="text-sm text-white/60">Saldo atual</span>
        <span className="font-display text-2xl font-extrabold">{data ? brl(data.balance_cents) : '—'}</span>
      </div>
      {info?.is_superadmin ? (
        <div className="mt-3 grid gap-2">
          <div className="grid grid-cols-[1fr_auto_auto] gap-2">
            <Input inputMode="decimal" placeholder="Valor em R$ (ex.: 100,00)" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Button disabled={busy} onClick={() => adjust(1)}>Adicionar</Button>
            <Button variant="outline" disabled={busy} onClick={() => adjust(-1)}>Remover</Button>
          </div>
          <Input placeholder="Descrição (opcional)" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />
          {error && <Alert tone="red">{error}</Alert>}
        </div>
      ) : <p className="mt-2 text-sm text-brand-muted">Somente o Super Admin adiciona ou remove créditos.</p>}
      {data && data.transactions.length > 0 && (
        <div className="mt-3 divide-y divide-black/5 rounded-2xl border border-black/5 p-2 text-sm">
          {txPage.pageItems.map((t) => (
            <div key={t.id} className="flex items-center gap-3 p-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{t.description || t.kind}{t.delivery_code ? ` · ${t.delivery_code}` : ''}</p>
                <p className="text-xs text-brand-muted">{dateTime(t.created_at)} · saldo após: {brl(t.balance_after_cents)}</p>
              </div>
              <span className={`font-bold ${t.amount_cents >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                {t.amount_cents >= 0 ? '+' : '−'}{brl(Math.abs(t.amount_cents))}
              </span>
            </div>
          ))}
        </div>
      )}
      <Pagination page={txPage.page} totalPages={txPage.totalPages} total={txPage.total} onPage={txPage.setPage} />
    </div>
  );
}

export function AdminMerchants() {
  const [rows, setRows] = useState<MerchantRow[] | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<MerchantRow | null>(null);
  const load = useCallback(() => {
    apiGet<{ merchants: MerchantRow[] }>('/admin/merchants').then((r) => setRows(r.merchants ?? [])).catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);
  useEffect(() => { if (sel && rows) { const fresh = rows.find((r) => r.id === sel.id); if (fresh && fresh !== sel) setSel(fresh); } }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = (rows ?? []).filter((r) => !q || [r.trade_name, r.profile.full_name, r.profile.email ?? '', r.cnpj ?? ''].some((x) => x.toLowerCase().includes(q.toLowerCase())));
  const addr = sel?.address;
  return (
    <AdminPage actions={<Manage role="merchant" onDone={load} />} title="Lojistas" subtitle={`${rows?.length ?? 0} cadastrados`}>
      <Input placeholder="Buscar por estabelecimento, responsável, e-mail ou CNPJ" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-md" />
      <div className="card mt-4 divide-y divide-black/5 p-2 xl:grid xl:grid-cols-2 xl:gap-x-4">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum lojista encontrado.</p> : list.map((r) => (
          <button key={r.id} onClick={() => setSel(r)} className="flex w-full items-center gap-3 p-3 text-left hover:bg-brand-bg">
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{r.trade_name} {r.profile.is_test_account && <Badge tone="yellow">Conta de teste</Badge>} {reviewStatus[r.document_status] && <Badge tone="gray">{reviewStatus[r.document_status]}</Badge>} {r.profile.blocked_at && <Badge tone="red">{statusLabel(r.profile)}</Badge>}</p>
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
            <StorefrontHero shop={sel} onReplaced={load} />
            <CnaeBlock shop={sel} />
            <h3 className="mb-2 mt-5 font-bold">Fotos e documentos enviados</h3>
            <div className="grid grid-cols-2 gap-3">
              {sel.logo_path
                ? <FileCard f={{ bucket: 'merchant-logos', path: sel.logo_path, label: 'Logo da loja',
                    replaceEndpoint: `/admin/merchants/${sel.id}/logo/replace`,
                    accept: 'image/jpeg,image/png,image/webp', onReplaced: load }} />
                : <MissingFileCard label="Logo da loja" replaceEndpoint={`/admin/merchants/${sel.id}/logo/replace`}
                    accept="image/jpeg,image/png,image/webp" onReplaced={load} />}
              {sel.profile.avatar_path
                ? <FileCard f={{ bucket: 'avatars', path: sel.profile.avatar_path, label: 'Foto do responsável',
                    replaceEndpoint: `/admin/people/${sel.profile.id}/avatar/replace`,
                    accept: 'image/jpeg,image/png,image/webp', onReplaced: load }} />
                : <MissingFileCard label="Foto do responsável" replaceEndpoint={`/admin/people/${sel.profile.id}/avatar/replace`}
                    accept="image/jpeg,image/png,image/webp" onReplaced={load} />}
            </div>

            {reviewStatus[sel.document_status] && <ReviewShop key={sel.id} shop={sel} done={()=>{load();setSel(null);}}/>}
            <MerchantCredits key={`credits-${sel.id}`} shopId={sel.id} />
            <TestAccountToggle p={sel.profile} onDone={load} />
            <div className="mt-4 flex justify-end"><Manage role="merchant" shop={sel} p={sel.profile} onDone={() => { load(); setSel(null); }} /></div>
          </>
        )}
      </Sheet>
    </AdminPage>
  );
}

