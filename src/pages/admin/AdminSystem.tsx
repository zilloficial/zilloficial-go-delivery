import { useCallback, useEffect, useState } from 'react';
import chamadaPadrao from '@/assets/chamada-padrao';
import { Copy, Link2, MessageCircle, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Sheet, Skeleton } from '@/components/ui';
import { api, apiDelete, apiGet, apiPatch, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, isValidEmail } from '@/lib/format';
import { normalizePricing, pricingPayload, type RawPricing } from '@/lib/pricing';
import {
  DistancePricingFields, formFromPricing, pricingFromForm, type DistancePricingForm,
} from './DistancePricingFields';
import { ALL_PERMS, PERM_LABEL, useAdmin, type AdminPerm } from '@/hooks/useAdmin';
import { useAuth } from '@/context/AuthProvider';
import { cn } from '@/lib/cn';
import { AdminPage } from './AdminLayout';
import { Pagination, usePagination } from '@/components/Pagination';
import { DynamicsZones } from './DynamicsZones';
import { SecuritySettings } from '@/pages/shared/SecuritySettings';

// ======================= TARIFAS
interface Pricing extends RawPricing { id: string; active: boolean; notes: string | null; created_at: string }
export function AdminPricing() {
  const [rows, setRows] = useState<Pricing[] | null>(null);
  const historyPage = usePagination(rows ?? []);
  const [f, setF] = useState<DistancePricingForm>(() => formFromPricing(null));
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiGet<{ pricing: Pricing[] }>('/admin/pricing').then((r) => {
      const list = r.pricing ?? []; setRows(list);
      const a = list.find((p) => p.active);
      if (a) setF(formFromPricing(a));
    }).catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);
  useEffect(load, [load]);
  // Sem comissão por corrida: 100% do frete é do entregador.
  const parsed = pricingFromForm(f);
  const save = async () => {
    if (!parsed) return;
    if (!confirm('Aplicar a nova tabela de distância? Vale para novas cotações; entregas já contratadas mantêm o valor.')) return;
    setBusy(true); setMsg(null);
    try { await apiPost('/admin/pricing', { ...pricingPayload(parsed), notes: notes || null }); setMsg({ tone: 'green', text: 'Nova tabela em vigor.' }); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  return (
    <AdminPage title="Tarifas" subtitle="Tabela de distância pela rota real: tarifa mínima + km iniciado em duas faixas. Sem comissão por corrida: 100% do frete é do entregador. A mesma tabela fica em Configurações Financeiras.">
      <div className="card space-y-4 p-5">
        <DistancePricingFields value={f} onChange={setF} />
        <Field label="Observação"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: reajuste de janeiro" /></Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button block loading={busy} disabled={!parsed} onClick={save}>Aplicar nova tabela</Button>
        <div>
          <h3 className="font-bold">Histórico</h3>
          <div className="mt-2 space-y-1 text-xs text-brand-muted">
            {historyPage.pageItems.map((p) => {
              const n = normalizePricing(p);
              return (
                <p key={p.id}>
                  {dateTime(p.created_at)} · {brl(n.base_fare_cents)} até {n.included_distance_m / 1000} km
                  {' '}+ {brl(n.tier1_per_km_cents)}/km iniciado até {n.tier1_km} km
                  {' '}+ {brl(n.tier2_per_km_cents)}/km acima {p.active && <Badge tone="green">vigente</Badge>} {p.notes}
                </p>
              );
            })}
          </div>
          <Pagination page={historyPage.page} totalPages={historyPage.totalPages} total={historyPage.total} onPage={historyPage.setPage} />
        </div>
      </div>
    </AdminPage>
  );
}

// ======================= CONFIGURAÇÕES
const SETTINGS: { key: string; label: string; unit: string }[] = [
  { key: 'offer_ttl_s', label: 'Tempo para o motoboy aceitar', unit: 'segundos' },
  { key: 'no_courier_timeout_s', label: 'Tempo máximo de busca', unit: 'segundos' },
  { key: 'max_offers_per_round', label: 'Motoboys chamados por rodada', unit: 'motoboys' },
  { key: 'courier_location_max_age_s', label: 'Localização considerada recente', unit: 'segundos' },
  { key: 'courier_online_max_age_s', label: 'Online em segundo plano sem sinal', unit: 'segundos' },
];

// Toque exclusivo de chamada de corrida: troca vale na hora, sem deploy.
function CallSoundCard() {
  const [info, setInfo] = useState<{ url: string; custom: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const load = useCallback(() => {
    apiGet<{ url: string; custom: boolean }>('/call-sound').then(setInfo).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  const upload = async (file: File | undefined) => {
    if (!file || busy) return;
    setBusy(true); setMsg(null);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      await api('/admin/call-sound', { method: 'POST', formData: form });
      setMsg({ tone: 'green', text: 'Som de chamada trocado. Já vale para os motoboys.' });
      load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const reset = async () => {
    if (!confirm('Voltar ao som padrão de chamada?')) return;
    setBusy(true); setMsg(null);
    try {
      await apiDelete('/admin/call-sound');
      setMsg({ tone: 'green', text: 'Som padrão restaurado.' });
      load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  return (
    <div className="card mt-4 max-w-4xl p-4">
      <p className="font-display text-base font-extrabold">Som de chamada de corrida</p>
      <p className="mt-1 text-sm text-brand-muted">
        Toque exclusivo que toca alto no celular do motoboy quando chega corrida
        (avisos, repasse e mensalidade não usam este som). Atual:{' '}
        <b>{info?.custom ? 'som trocado por você' : 'som padrão'}</b>.
        Envie mp3, ogg ou wav de até 3 MB — vale na hora, sem atualizar o app.
        Com o app aberto o toque toca alto sozinho, sem o motoboy precisar
        ativar nada. Limite do aparelho: com o app fechado ou o volume no
        zero, nenhum aplicativo web consegue tocar som próprio — aí vale a
        notificação do sistema.
      </p>
      {info && <audio controls src={info.url || chamadaPadrao} className="mt-3 w-full" />}
      <div className="mt-3 flex flex-wrap gap-2">
        <label className={`btn-primary cursor-pointer ${busy ? 'pointer-events-none opacity-50' : ''}`}>
          {busy ? 'Enviando…' : 'Trocar som da chamada'}
          <input type="file" accept="audio/mpeg,audio/ogg,audio/wav,.mp3,.ogg,.wav" className="hidden" disabled={busy}
            onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {info?.custom && (
          <Button variant="outline" onClick={reset} disabled={busy}>Voltar ao som padrão</Button>
        )}
      </div>
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </div>
  );
}

// Controles de gasto com IA: desligada por padrão, sem provedor real ligado.
// Pausar/reativar e tetos são só do superadmin (servidor confere).
interface AiInfo {
  provider_configured: boolean;
  controls: { enabled: boolean; paused: boolean; daily_budget_cents: number; monthly_budget_cents: number; user_daily_calls: number; per_minute: number };
  suggested: { daily_budget_cents: number; monthly_budget_cents: number };
  spent_today_cents: number; spent_month_cents: number;
  alerts: { period: string; threshold: number; status: string }[];
}
function AiControlsCard() {
  const [info, setInfo] = useState<AiInfo | null>(null);
  const [daily, setDaily] = useState('');
  const [monthly, setMonthly] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const load = useCallback(() => {
    apiGet<AiInfo>('/admin/ai').then((r) => {
      setInfo(r);
      setDaily(String(r.controls.daily_budget_cents / 100));
      setMonthly(String(r.controls.monthly_budget_cents / 100));
    }).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  const save = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await apiPut('/admin/ai/settings', body); setMsg({ tone: 'green', text: ok }); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  if (!info) return null;
  const paused = info.controls.paused || !info.controls.enabled;
  return (
    <div className="card mt-4 max-w-4xl p-4">
      <p className="font-display text-base font-extrabold">IA — controle de gastos</p>
      <p className="mt-1 text-sm text-brand-muted">
        Estado: <b>{paused ? 'desligada/pausada' : 'ligada'}</b>
        {' '}· provedor: <b>{info.provider_configured ? 'simulado (dev/teste)' : 'nenhum ligado'}</b>
        {' '}· gasto hoje <b>{brl(info.spent_today_cents)}</b> · no mês <b>{brl(info.spent_month_cents)}</b>
        {' '}(BRL, America/Cuiaba). Sem orçamento configurado, toda chamada é bloqueada.
        Sugerido para começar: {brl(info.suggested.daily_budget_cents)}/dia e {brl(info.suggested.monthly_budget_cents)}/mês — sugestão não é o valor configurado.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Teto por dia (R$)"><Input inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value.replace(/[^0-9.,]/g, ''))} /></Field>
        <Field label="Teto por mês (R$)"><Input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value.replace(/[^0-9.,]/g, ''))} /></Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="outline" loading={busy} onClick={() => save({
          daily_budget_cents: Math.round(Number(daily.replace(',', '.')) * 100) || 0,
          monthly_budget_cents: Math.round(Number(monthly.replace(',', '.')) * 100) || 0,
        }, 'Tetos salvos.')}>Salvar tetos</Button>
        {paused
          ? <Button loading={busy} onClick={() => save({ enabled: true, paused: false }, 'IA reativada (ainda sem provedor real ligado).')}>Reativar IA</Button>
          : <Button variant="outline" loading={busy} onClick={() => save({ paused: true }, 'IA pausada. Nenhuma chamada chega ao provedor.')}>Pausar IA agora</Button>}
      </div>
      {info.alerts.length > 0 && (
        <p className="mt-2 text-xs text-brand-muted">
          Alertas recentes: {info.alerts.map((a) => `${a.threshold}% (${a.status})`).join(' · ')}
        </p>
      )}
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </div>
  );
}

export function AdminSettings() {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  useEffect(() => { apiGet<{ settings: { key: string; value: unknown }[] }>('/admin/settings').then((r) => setVals(Object.fromEntries((r.settings ?? []).map((x) => [x.key, String(x.value)])))).catch(() => undefined); }, []);
  const save = async (key: string) => {
    setMsg(null);
    try { await apiPut(`/admin/settings/${key}`, { value: Number(vals[key]) }); setMsg({ tone: 'green', text: 'Configuração salva.' }); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };
  return (
    <AdminPage title="Configurações" subtitle="Regras de operação. Alterações valem imediatamente e ficam na auditoria.">
      <div className="max-w-4xl"><SecuritySettings /></div>
      <div className="card mt-6 max-w-4xl divide-y divide-black/5 p-2">
        {SETTINGS.map((s) => (
          <div key={s.key} className="flex items-center gap-3 p-3">
            <div className="flex-1"><p className="font-medium">{s.label}</p><p className="text-xs text-brand-muted">{s.unit}</p></div>
            <Input inputMode="numeric" className="h-10 w-24" value={vals[s.key] ?? ''} onChange={(e) => setVals({ ...vals, [s.key]: e.target.value.replace(/\D/g, '') })} />
            <Button size="sm" variant="outline" onClick={() => save(s.key)}>Salvar</Button>
          </div>
        ))}
      </div>
      {msg && <div className="mt-3 max-w-4xl"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <CallSoundCard />
      <AiControlsCard />
    </AdminPage>
  );
}

// ======================= EQUIPE
interface Member { user_id: string; email: string; full_name: string; is_superadmin: boolean; permissions: AdminPerm[]; active: boolean; created_at: string }
interface Invite { id: string; email: string; full_name: string; is_superadmin: boolean; permissions: AdminPerm[]; expires_at: string | null; created_at: string }

function PermPicker({ value, onChange, allowTeam }: { value: AdminPerm[]; onChange: (v: AdminPerm[]) => void; allowTeam: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      {ALL_PERMS.filter((p) => allowTeam || p !== 'team').map((p) => {
        const on = value.includes(p);
        return <button type="button" key={p} onClick={() => onChange(on ? value.filter((x) => x !== p) : [...value, p])}
          aria-pressed={on} className={cn('chip', on && 'chip-active')}>{PERM_LABEL[p]}</button>;
      })}
    </div>
  );
}

/** Link de convite pronto para copiar ou enviar pelo WhatsApp (sem e-mail na v1). */
function InviteLinkBox({ name, link }: { name: string; link: string }) {
  const [copied, setCopied] = useState(false);
  const text = `Olá, ${name}! Você foi convidado(a) para a equipe da GO Delivery. Crie sua senha neste link (vale por 7 dias): ${link}`;
  return (
    <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
      <p className="text-sm font-semibold text-emerald-800">Link de convite pronto</p>
      <p className="mt-1 break-all font-mono text-xs text-emerald-900">{link}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true); }}><Copy className="h-4 w-4" />{copied ? 'Copiado' : 'Copiar link'}</Button>
        <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><Button size="sm"><MessageCircle className="h-4 w-4" />Enviar no WhatsApp</Button></a>
      </div>
      <p className="mt-2 text-xs text-emerald-800">Por segurança o link só aparece agora. Se perder, gere outro em “Novo link”.</p>
    </div>
  );
}

export function AdminTeam() {
  const { profile } = useAuth();
  const { info } = useAdmin();
  const superadmin = !!info?.is_superadmin;
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [inv, setInv] = useState<{ email: string; name: string; perms: AdminPerm[]; superadmin: boolean } | null>(null);
  const [created, setCreated] = useState<{ name: string; link: string } | null>(null);
  const [edit, setEdit] = useState<Member | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiGet<{ members: Member[]; invites: Invite[] }>('/admin/team')
      .then((r) => { setMembers(r.members ?? []); setInvites(r.invites ?? []); }).catch(() => setMembers([]));
  }, []);
  useEffect(load, [load]);

  const createInvite = async () => {
    if (!inv) return;
    setBusy(true); setMsg(null);
    try {
      if (!isValidEmail(inv.email)) throw new Error('E-mail inválido');
      if (inv.name.trim().length < 3) throw new Error('Informe o nome');
      if (!inv.superadmin && inv.perms.length === 0) throw new Error('Escolha ao menos uma área');
      const r = await apiPost<{ link: string }>('/admin/invites', { email: inv.email, full_name: inv.name, permissions: inv.superadmin ? ALL_PERMS : inv.perms, is_superadmin: inv.superadmin });
      setCreated({ name: inv.name.trim().split(' ')[0], link: r.link });
      setInv(null); load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const renew = async (i: Invite) => {
    try { const r = await apiPost<{ link: string }>(`/admin/invites/${i.id}/renew`); setCreated({ name: i.full_name.split(' ')[0], link: r.link }); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };
  const revoke = async (id: string) => { await apiDelete(`/admin/invites/${id}`).catch((e) => setMsg({ tone: 'red', text: errorMessage(e) })); load(); };
  const saveMember = async () => {
    if (!edit) return;
    setBusy(true); setMsg(null);
    try { await apiPatch(`/admin/members/${edit.user_id}`, { permissions: edit.permissions, is_superadmin: edit.is_superadmin, active: edit.active }); setEdit(null); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <AdminPage title="Equipe" subtitle="Pessoas com acesso ao painel e o que cada uma pode fazer."
      actions={<Button onClick={() => { setCreated(null); setInv({ email: '', name: '', perms: ['dashboard'], superadmin: false }); }}><UserPlus className="h-4 w-4" />Convidar pessoa</Button>}>
      {created && <div className="mb-4"><InviteLinkBox name={created.name} link={created.link} /></div>}
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="card divide-y divide-black/5 p-2">
        {!members ? <Skeleton className="h-32" /> : members.map((m) => (
          <div key={m.user_id} className="flex flex-wrap items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{m.full_name} {m.user_id === profile?.id && <span className="text-xs text-brand-muted">(você)</span>}</p>
              <p className="truncate text-xs text-brand-muted">{m.email}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {m.is_superadmin ? <Badge tone="dark"><ShieldCheck className="h-3 w-3" />Superadmin · acesso total</Badge> : m.permissions.map((p) => <Badge key={p} tone="orange">{PERM_LABEL[p]}</Badge>)}
                {!m.active && <Badge tone="red">Desativado</Badge>}
              </div>
            </div>
            {superadmin && <Button variant="outline" size="sm" onClick={() => setEdit({ ...m })}>Editar</Button>}
          </div>
        ))}
      </div>
      {invites.length > 0 && (
        <>
          <h2 className="mb-2 mt-6 font-bold">Convites pendentes</h2>
          <div className="card divide-y divide-black/5 p-2">
            {invites.map((i) => (
              <div key={i.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1"><p className="font-semibold">{i.full_name}</p><p className="text-xs text-brand-muted">{i.email} · {i.expires_at && new Date(i.expires_at) > new Date() ? `link vale até ${dateTime(i.expires_at)}` : 'link expirado'}</p></div>
                <Button variant="outline" size="sm" onClick={() => renew(i)}><Link2 className="h-4 w-4" />Novo link</Button>
                <Button variant="danger" size="sm" onClick={() => revoke(i.id)}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
          </div>
        </>
      )}
      <Sheet open={!!inv} onClose={() => setInv(null)} title="Convidar pessoa">
        {inv && (
          <div className="space-y-3">
            <Field label="Nome"><Input value={inv.name} onChange={(e) => setInv({ ...inv, name: e.target.value })} /></Field>
            <Field label="E-mail (será o login)"><Input type="email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} /></Field>
            {superadmin && <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={inv.superadmin} onChange={(e) => setInv({ ...inv, superadmin: e.target.checked })} />Superadmin (acesso total, inclusive equipe)</label>}
            {!inv.superadmin && <Field label="O que pode acessar"><PermPicker value={inv.perms} onChange={(perms) => setInv({ ...inv, perms })} allowTeam={superadmin} /></Field>}
            <p className="text-xs text-brand-muted">Você recebe um link para enviar à pessoa. Ao abrir, ela cria a própria senha.</p>
            {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
            <Button block size="lg" loading={busy} onClick={createInvite}>Gerar link de convite</Button>
          </div>
        )}
      </Sheet>
      <Sheet open={!!edit} onClose={() => setEdit(null)} title={edit?.full_name}>
        {edit && (
          <div className="space-y-3">
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={edit.is_superadmin} disabled={edit.user_id === profile?.id} onChange={(e) => setEdit({ ...edit, is_superadmin: e.target.checked })} />Superadmin</label>
            {!edit.is_superadmin && <PermPicker value={edit.permissions} onChange={(permissions) => setEdit({ ...edit, permissions })} allowTeam />}
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={edit.active} disabled={edit.user_id === profile?.id} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />Acesso ativo</label>
            <Button block size="lg" loading={busy} onClick={saveMember}>Salvar</Button>
          </div>
        )}
      </Sheet>
    </AdminPage>
  );
}

// ======================= AUDITORIA
interface Log { id: number; action: string; entity: string; entity_id: string | null; data: Record<string, unknown>; created_at: string; actor_id: string | null; actor_name: string | null }
const ACTION: Record<string, string> = {
  'admin.courier_decision': 'Decisão sobre motoboy', 'admin.block': 'Bloqueio de conta', 'admin.unblock': 'Desbloqueio', 'admin.cancel_delivery': 'Cancelamento pela equipe',
  'admin.update_pricing': 'Tarifa alterada', 'admin.update_setting': 'Configuração alterada', 'admin.broadcast': 'Aviso enviado', 'admin.invite': 'Convite à equipe', 'admin.update_member': 'Permissões alteradas',
  'admin.prepare_release': 'Versão em preparação salva', 'admin.publish_release': 'Versão publicada',
  'admin.joined': 'Entrou na equipe', 'admin.renew_invite': 'Link de convite renovado', 'admin.revoke_invite': 'Convite cancelado', 'admin.bootstrap_superadmin': 'Primeiro acesso do superadmin', 'delivery.create': 'Entrega criada', 'account.delete': 'Conta excluída',
};
export function AdminAudit() {
  const [rows, setRows] = useState<Log[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { apiGet<{ logs: Log[] }>('/admin/audit').then((r) => setRows(r.logs ?? [])).catch(() => setRows([])); }, []);
  const list = (rows ?? []).filter((r) => !q || `${r.action} ${ACTION[r.action] ?? ''} ${r.actor_name ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const listPage = usePagination(list, [q]);
  return (
    <AdminPage title="Auditoria" subtitle="Registro das ações sensíveis · últimas 300">
      <Input placeholder="Filtrar por ação ou pessoa" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-sm" />
      <div className="card mt-4 divide-y divide-black/5 p-2">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum registro.</p> : listPage.pageItems.map((r) => (
          <div key={r.id} className="p-3 text-sm">
            <p><b>{ACTION[r.action] ?? r.action}</b> <span className="text-brand-muted">· {r.actor_name ?? (r.actor_id ? 'usuário' : 'sistema')} · {dateTime(r.created_at)}</span></p>
            {Object.keys(r.data ?? {}).length > 0 && <p className="mt-0.5 truncate font-mono text-caption text-brand-muted">{JSON.stringify(r.data)}</p>}
          </div>
        ))}
      </div>
      {rows && <Pagination page={listPage.page} totalPages={listPage.totalPages} total={listPage.total} onPage={listPage.setPage} />}
    </AdminPage>
  );
}

// ======================= DINÂMICA (Super Admin)
const DYNAMICS_FIELDS: { key: string; label: string; unit: string; hint: string }[] = [
  { key: 'dispatch_radius_initial_m', label: 'Raio inicial de busca', unit: 'metros', hint: 'Começa buscando motoboys neste raio da coleta.' },
  { key: 'dispatch_radius_max_m', label: 'Raio máximo de busca', unit: 'metros', hint: 'O raio cresce até aqui se ninguém aceitar.' },
  { key: 'offer_ttl_s', label: 'Tempo da oferta', unit: 'segundos', hint: 'Tempo para o motoboy aceitar cada oferta.' },
  { key: 'no_courier_timeout_s', label: 'Tempo máximo de busca', unit: 'segundos', hint: 'Depois disso a chamada encerra sem motoboy.' },
  { key: 'max_offers_per_round', label: 'Motoboys chamados por rodada', unit: 'motoboys', hint: 'Quantos recebem a oferta de uma vez.' },
  { key: 'max_active_deliveries', label: 'Entregas ativas por motoboy', unit: 'entregas', hint: 'Quantas corridas o motoboy pode levar ao mesmo tempo. Cada uma é cobrada e paga separada.' },
  { key: 'preferred_courier_window_s', label: 'Espera da chamada direcionada', unit: 'segundos', hint: 'Tempo só para o motoboy escolhido antes de abrir para todos.' },
  { key: 'preferred_courier_radius_m', label: 'Raio do motoboy escolhido', unit: 'metros', hint: 'Distância máxima para chamar em específico.' },
  { key: 'max_route_distance_m', label: 'Distância máxima da rota', unit: 'metros', hint: 'Limite da rota completa, com todas as paradas.' },
  { key: 'max_stops_per_route', label: 'Paradas por rota', unit: 'paradas', hint: 'Máximo de entregas numa saída só.' },
  { key: 'courier_location_max_age_s', label: 'Localização considerada recente', unit: 'segundos', hint: 'GPS mais novo que isso é posição ao vivo; mais velho, motoboy online em segundo plano (última posição conhecida).' },
  { key: 'courier_online_max_age_s', label: 'Online em segundo plano sem sinal', unit: 'segundos', hint: 'Quanto tempo o online vale com o app fechado antes de desligar sozinho. 43200 = 12 horas.' },
  { key: 'route_deviation_tolerance_m', label: 'Rota obrigatória: tolerância de desvio', unit: 'metros', hint: 'Afastamento da rota após a coleta que ainda é tolerado.' },
  { key: 'route_deviation_warn_after_s', label: 'Rota obrigatória: aviso após', unit: 'segundos', hint: 'Fora da rota por esse tempo, o entregador é avisado.' },
  { key: 'route_deviation_cancel_after_s', label: 'Rota obrigatória: cancela após o aviso', unit: 'segundos', hint: 'Persistindo fora da rota depois do aviso, cancela e estorna o lojista.' },
  { key: 'route_deviation_max_accuracy_m', label: 'Rota obrigatória: precisão máxima do GPS', unit: 'metros', hint: 'GPS pior que isso não conta para desvio.' },
  { key: 'route_deviation_min_points', label: 'Rota obrigatória: pontos mínimos', unit: 'pontos', hint: 'Pontos de GPS consistentes fora da rota para avisar/cancelar.' },
  { key: 'same_route_max_extra_m', label: 'Mesma rota: trecho adicional tolerado', unit: 'metros', hint: 'Quanto a rota pode crescer para o lojista adicionar outra entrega ao entregador que já aceitou.' },
  { key: 'same_route_max_extra_pct', label: 'Mesma rota: tolerância percentual', unit: '% da rota', hint: 'Vale o maior entre os metros acima e esse percentual da rota original.' },
  { key: 'delivery_deadline_minutes', label: 'Prazo por entrega', unit: 'minutos', hint: 'Tempo da coleta (ou da entrega anterior, na fila) para concluir. Estourou: cancela, estorna o lojista e o entregador não recebe.' },
];
export function AdminDynamics() {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [price, setPrice] = useState<DistancePricingForm>(() => formFromPricing(null));
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiGet<{ dynamics: Record<string, number>; pricing: RawPricing | null }>('/admin/dynamics').then((r) => {
      setVals(Object.fromEntries(Object.entries(r.dynamics ?? {}).map(([k, v]) => [k, String(v)])));
      setPrice(formFromPricing(r.pricing));
    }).catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);
  useEffect(load, [load]);
  const parsedPrice = pricingFromForm(price);
  const save = async () => {
    if (!parsedPrice) return;
    setBusy(true); setMsg(null);
    try {
      await apiPut('/admin/dynamics', {
        dynamics: Object.fromEntries(DYNAMICS_FIELDS.map((f) => [f.key, Number(vals[f.key])])),
        pricing: pricingPayload(parsedPrice),
      });
      setMsg({ tone: 'green', text: 'Dinâmica salva e já valendo.' });
      load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  return (
    <AdminPage title="Dinâmica" subtitle="Comportamento do sistema em tempo real. Só o Super Admin altera; vale na hora e fica na auditoria.">
      <div className="max-w-4xl space-y-5">
        <section className="card p-5">
          <h2 className="font-display text-lg font-extrabold">Tabela de distância</h2>
          <p className="mb-4 mt-1 text-sm text-brand-muted">
            A mesma tabela de Configurações Financeiras: tarifa mínima + km iniciado em duas faixas.
          </p>
          <DistancePricingFields value={price} onChange={setPrice} />
        </section>
        <section className="card p-5">
          <h2 className="font-display text-lg font-extrabold">Mensalidade, pacotes e taxas</h2>
          <p className="mt-1 text-sm text-brand-muted">
            Você entrega. Você ganha. 100% é seu! O cadastro do entregador é gratuito e, para receber
            chamados, vale a assinatura. Mensalidade, dias grátis (de 1 dia até quantos você decidir),
            pacotes, taxas de recarga e a tabela de distância ficam reunidos em{' '}
            <a href="/admin/monetizacao" className="font-bold text-brand-orange">Configurações Financeiras</a>.
          </p>
        </section>
        <section className="card divide-y divide-black/5 p-2">
          {DYNAMICS_FIELDS.map((f) => (
            <div key={f.key} className="flex items-center gap-3 p-3">
              <div className="flex-1">
                <p className="font-medium">{f.label}</p>
                <p className="text-xs text-brand-muted">{f.hint} ({f.unit})</p>
              </div>
              <Input inputMode="numeric" className="h-10 w-28" value={vals[f.key] ?? ''}
                onChange={(e) => setVals({ ...vals, [f.key]: e.target.value.replace(/\D/g, '') })} />
            </div>
          ))}
        </section>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button size="lg" block loading={busy} disabled={!parsedPrice} onClick={save}>Salvar dinâmica</Button>
        <DynamicsZones />
      </div>
    </AdminPage>
  );
}
