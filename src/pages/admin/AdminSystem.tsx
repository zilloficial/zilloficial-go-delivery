import { useCallback, useEffect, useState } from 'react';
import { Copy, Link2, MessageCircle, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Sheet, Skeleton } from '@/components/ui';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, isValidEmail } from '@/lib/format';
import { calculatePrice } from '@shared/pricing';
import { ALL_PERMS, PERM_LABEL, useAdmin, type AdminPerm } from '@/hooks/useAdmin';
import { useAuth } from '@/context/AuthProvider';
import { cn } from '@/lib/cn';
import { AdminPage } from './AdminLayout';

// ======================= TARIFAS
interface Pricing { id: string; base_fare_cents: number; included_distance_m: number; per_km_cents: number; platform_fee_bps: number; active: boolean; notes: string | null; created_at: string }
export function AdminPricing() {
  const [rows, setRows] = useState<Pricing[] | null>(null);
  const [f, setF] = useState({ base: '', included: '', perKm: '', fee: '', notes: '' });
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiGet<{ pricing: Pricing[] }>('/admin/pricing').then((r) => {
      const list = r.pricing ?? []; setRows(list);
      const a = list.find((p) => p.active);
      if (a) setF({ base: (a.base_fare_cents / 100).toFixed(2).replace('.', ','), included: String(a.included_distance_m / 1000).replace('.', ','), perKm: (a.per_km_cents / 100).toFixed(2).replace('.', ','), fee: String(a.platform_fee_bps / 100).replace('.', ','), notes: '' });
    });
  }, []);
  useEffect(load, [load]);
  const num = (v: string) => Number(v.replace(',', '.'));
  const parsed = { base_fare_cents: Math.round(num(f.base) * 100), included_distance_m: Math.round(num(f.included) * 1000), per_km_cents: Math.round(num(f.perKm) * 100), platform_fee_bps: Math.round(num(f.fee) * 100) };
  const valid = parsed.base_fare_cents > 0 && parsed.included_distance_m >= 0 && parsed.per_km_cents >= 0 && parsed.platform_fee_bps >= 0 && parsed.platform_fee_bps <= 10000;
  const examples = valid ? [2000, 5000, 10000].map((m) => ({ m, p: calculatePrice(m, parsed) })) : [];
  const save = async () => {
    if (!confirm('Aplicar a nova tarifa? Vale para novas cotações; entregas já contratadas mantêm o valor.')) return;
    setBusy(true); setMsg(null);
    try { await apiPost('/admin/pricing', { ...parsed, notes: f.notes || null }); setMsg({ tone: 'green', text: 'Nova tarifa em vigor.' }); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  return (
    <AdminPage title="Tarifas" subtitle="Frete = tarifa mínima + km adicional além da distância inclusa, calculado pela rota real.">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card space-y-3 p-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Tarifa mínima (R$)"><Input inputMode="decimal" value={f.base} onChange={(e) => setF({ ...f, base: e.target.value })} /></Field>
            <Field label="Distância inclusa (km)"><Input inputMode="decimal" value={f.included} onChange={(e) => setF({ ...f, included: e.target.value })} /></Field>
            <Field label="Km adicional (R$)"><Input inputMode="decimal" value={f.perKm} onChange={(e) => setF({ ...f, perKm: e.target.value })} /></Field>
            <Field label="Comissão GO (%)"><Input inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></Field>
          </div>
          <Field label="Observação"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Ex.: reajuste de janeiro" /></Field>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Button block loading={busy} disabled={!valid} onClick={save}>Aplicar nova tarifa</Button>
        </div>
        <div className="card p-5">
          <h2 className="font-bold">Simulação</h2>
          <table className="mt-3 w-full text-sm">
            <thead className="text-left text-xs text-brand-muted"><tr><th className="pb-2">Distância</th><th>Lojista paga</th><th>Motoboy</th><th>GO</th></tr></thead>
            <tbody>{examples.map(({ m, p }) => <tr key={m} className="border-t border-black/5"><td className="py-2">{m / 1000} km</td><td>{brl(p.total_cents)}</td><td>{brl(p.courier_payout_cents)}</td><td>{brl(p.platform_fee_cents)}</td></tr>)}</tbody>
          </table>
          <h3 className="mt-6 font-bold">Histórico</h3>
          <div className="mt-2 space-y-1 text-xs text-brand-muted">
            {(rows ?? []).map((p) => <p key={p.id}>{dateTime(p.created_at)} · {brl(p.base_fare_cents)} até {p.included_distance_m / 1000} km + {brl(p.per_km_cents)}/km · {p.platform_fee_bps / 100}% {p.active && <Badge tone="green">vigente</Badge>} {p.notes}</p>)}
          </div>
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
  { key: 'settlement_hours', label: 'Prazo para liberar o ganho do motoboy', unit: 'horas' },
  { key: 'code_ttl_minutes', label: 'Validade do código de entrega', unit: 'minutos' },
  { key: 'code_max_attempts', label: 'Tentativas do código', unit: 'tentativas' },
  { key: 'code_max_sends', label: 'Reenvios do código', unit: 'envios' },
];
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
      <div className="card max-w-2xl divide-y divide-black/5 p-2">
        {SETTINGS.map((s) => (
          <div key={s.key} className="flex items-center gap-3 p-3">
            <div className="flex-1"><p className="font-medium">{s.label}</p><p className="text-xs text-brand-muted">{s.unit}</p></div>
            <Input inputMode="numeric" className="h-10 w-24" value={vals[s.key] ?? ''} onChange={(e) => setVals({ ...vals, [s.key]: e.target.value.replace(/\D/g, '') })} />
            <Button size="sm" variant="outline" onClick={() => save(s.key)}>Salvar</Button>
          </div>
        ))}
      </div>
      {msg && <div className="mt-3 max-w-2xl"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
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
          className={cn('rounded-xl border px-3 py-2 text-sm font-medium', on ? 'border-brand-orange bg-orange-50 text-brand-orange' : 'border-black/10')}>{PERM_LABEL[p]}</button>;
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
  return (
    <AdminPage title="Auditoria" subtitle="Registro das ações sensíveis · últimas 300">
      <Input placeholder="Filtrar por ação ou pessoa" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-sm" />
      <div className="card mt-4 divide-y divide-black/5 p-2">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum registro.</p> : list.map((r) => (
          <div key={r.id} className="p-3 text-sm">
            <p><b>{ACTION[r.action] ?? r.action}</b> <span className="text-brand-muted">· {r.actor_name ?? (r.actor_id ? 'usuário' : 'sistema')} · {dateTime(r.created_at)}</span></p>
            {Object.keys(r.data ?? {}).length > 0 && <p className="mt-0.5 truncate font-mono text-[11px] text-brand-muted">{JSON.stringify(r.data)}</p>}
          </div>
        ))}
      </div>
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
  { key: 'preferred_courier_window_s', label: 'Espera da chamada direcionada', unit: 'segundos', hint: 'Tempo só para o motoboy escolhido antes de abrir para todos.' },
  { key: 'preferred_courier_radius_m', label: 'Raio do motoboy escolhido', unit: 'metros', hint: 'Distância máxima para chamar em específico.' },
  { key: 'max_route_distance_m', label: 'Distância máxima da rota', unit: 'metros', hint: 'Limite da rota completa, com todas as paradas.' },
  { key: 'max_stops_per_route', label: 'Paradas por rota', unit: 'paradas', hint: 'Máximo de entregas numa saída só.' },
  { key: 'courier_location_max_age_s', label: 'Localização considerada recente', unit: 'segundos', hint: 'GPS mais velho que isso não entra na busca.' },
  { key: 'settlement_hours', label: 'Prazo para liberar o ganho', unit: 'horas', hint: 'Tempo até o ganho do motoboy ficar disponível.' },
];
export function AdminDynamics() {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [price, setPrice] = useState({ base: '', included: '', perKm: '', fee: '' });
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiGet<{ dynamics: Record<string, number>; pricing: Pricing | null }>('/admin/dynamics').then((r) => {
      setVals(Object.fromEntries(Object.entries(r.dynamics ?? {}).map(([k, v]) => [k, String(v)])));
      if (r.pricing) setPrice({
        base: (r.pricing.base_fare_cents / 100).toFixed(2).replace('.', ','),
        included: String(r.pricing.included_distance_m / 1000).replace('.', ','),
        perKm: (r.pricing.per_km_cents / 100).toFixed(2).replace('.', ','),
        fee: String(r.pricing.platform_fee_bps / 100).replace('.', ','),
      });
    }).catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);
  useEffect(load, [load]);
  const num = (v: string) => Number(v.replace(',', '.'));
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await apiPut('/admin/dynamics', {
        dynamics: Object.fromEntries(DYNAMICS_FIELDS.map((f) => [f.key, Number(vals[f.key])])),
        pricing: {
          base_fare_cents: Math.round(num(price.base) * 100),
          included_distance_m: Math.round(num(price.included) * 1000),
          per_km_cents: Math.round(num(price.perKm) * 100),
          platform_fee_bps: Math.round(num(price.fee) * 100),
        },
      });
      setMsg({ tone: 'green', text: 'Dinâmica salva e já valendo.' });
      load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  return (
    <AdminPage title="Dinâmica" subtitle="Comportamento do sistema em tempo real. Só o Super Admin altera; vale na hora e fica na auditoria.">
      <div className="max-w-3xl space-y-5">
        <section className="card p-5">
          <h2 className="font-display text-lg font-extrabold">Tarifa</h2>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Field label="Tarifa mínima (R$)"><Input inputMode="decimal" value={price.base} onChange={(e) => setPrice({ ...price, base: e.target.value })} /></Field>
            <Field label="Km incluídos"><Input inputMode="decimal" value={price.included} onChange={(e) => setPrice({ ...price, included: e.target.value })} /></Field>
            <Field label="Valor por km adicional (R$)"><Input inputMode="decimal" value={price.perKm} onChange={(e) => setPrice({ ...price, perKm: e.target.value })} /></Field>
            <Field label="Taxa da plataforma (%)"><Input inputMode="decimal" value={price.fee} onChange={(e) => setPrice({ ...price, fee: e.target.value })} /></Field>
          </div>
          <p className="mt-3 text-sm text-brand-muted">Ex.: rota de 5 km = {brl(Math.round((num(price.base) + Math.max(0, 5 - num(price.included)) * num(price.perKm)) * 100))} para o lojista.</p>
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
        <Button size="lg" block loading={busy} onClick={save}>Salvar dinâmica</Button>
      </div>
    </AdminPage>
  );
}
