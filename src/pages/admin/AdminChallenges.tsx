import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, Trash2, Trophy } from 'lucide-react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import { AdminPage } from './AdminLayout';

interface Challenge {
  id: string; title: string; description: string | null; target_deliveries: number;
  reward_kind: 'bonus' | 'manual'; bonus_cents: number | null; benefit_text: string | null;
  starts_at: string; ends_at: string; active: boolean; completions_count: number;
}
interface Completion {
  id: string; challenge_title: string; courier_name: string; deliveries_count: number;
  bonus_cents: number | null; completed_at: string;
}

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 0, 0); return toLocalInput(d.toISOString()); };
const nowInput = () => toLocalInput(new Date().toISOString());

export function AdminChallenges() {
  const [rows, setRows] = useState<Challenge[]>([]);
  const [completions, setCompletions] = useState<Completion[]>([]);
  const [editing, setEditing] = useState<Challenge | null>(null);
  const [form, setForm] = useState({
    title: '', description: '', target: '10', kind: 'bonus' as 'bonus' | 'manual',
    bonus: '', benefit: '', starts: nowInput(), ends: endOfToday(), active: true,
  });
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    apiGet<{ challenges: Challenge[]; completions: Completion[] }>('/admin/challenges')
      .then((r) => { setRows(r.challenges ?? []); setCompletions(r.completions ?? []); })
      .catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);
  useEffect(load, [load]);

  const reset = () => {
    setEditing(null);
    setForm({ title: '', description: '', target: '10', kind: 'bonus', bonus: '', benefit: '', starts: nowInput(), ends: endOfToday(), active: true });
  };
  const startEdit = (c: Challenge) => {
    setEditing(c);
    setForm({
      title: c.title, description: c.description ?? '', target: String(c.target_deliveries),
      kind: c.reward_kind,
      bonus: c.bonus_cents != null ? (c.bonus_cents / 100).toFixed(2).replace('.', ',') : '',
      benefit: c.benefit_text ?? '', starts: toLocalInput(c.starts_at), ends: toLocalInput(c.ends_at),
      active: c.active,
    });
  };
  const num = (v: string) => Number(v.replace(',', '.'));
  const save = async () => {
    setBusy(true); setMsg(null);
    const body = {
      title: form.title.trim(), description: form.description.trim() || null,
      target_deliveries: Number(form.target), reward_kind: form.kind,
      bonus_cents: form.kind === 'bonus' ? Math.round(num(form.bonus) * 100) : null,
      benefit_text: form.kind === 'manual' ? form.benefit.trim() : null,
      starts_at: new Date(form.starts).toISOString(), ends_at: new Date(form.ends).toISOString(),
      active: form.active,
    };
    try {
      if (editing) await apiPut(`/admin/challenges/${editing.id}`, body);
      else await apiPost('/admin/challenges', body);
      setMsg({ tone: 'green', text: `Desafio "${body.title}" ${editing ? 'atualizado' : 'lançado'} — o motoboy já vê na home.` });
      reset(); load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const remove = async (c: Challenge) => {
    if (!confirm(`Apagar o desafio "${c.title}"? Quem já completou mantém o bônus creditado.`)) return;
    try { await apiDelete(`/admin/challenges/${c.id}`); if (editing?.id === c.id) reset(); load(); }
    catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };
  const valid = form.title.trim().length >= 3 && Number(form.target) >= 1
    && (form.kind === 'bonus' ? num(form.bonus) > 0 : form.benefit.trim().length > 0)
    && form.starts && form.ends && new Date(form.ends) > new Date(form.starts);

  return (
    <AdminPage title="Desafios" subtitle="Desafio do dia do motoboy: meta de entregas no período, bônus creditado no saldo ao completar (uma única vez) ou benefício manual.">
      <div className="max-w-4xl space-y-5">
        <section className="card p-5">
          <h2 className="flex items-center gap-2 font-display text-lg font-extrabold">
            <Trophy className="h-5 w-5 text-brand-orange" /> {editing ? 'Editar desafio' : 'Lançar desafio'}
          </h2>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Field label="Título"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Ex.: Faça 10 entregas hoje" /></Field>
            <Field label="Meta de entregas"><Input inputMode="numeric" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Descrição (opcional)"><Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Ex.: Vale para entregas concluídas hoje" /></Field>
            <Field label="Benefício">
              <div className="flex gap-2">
                <button type="button" onClick={() => setForm({ ...form, kind: 'bonus' })}
                  className={`h-12 flex-1 rounded-2xl font-bold ${form.kind === 'bonus' ? 'bg-go-gradient text-white' : 'bg-brand-bg'}`}>Bônus em R$</button>
                <button type="button" onClick={() => setForm({ ...form, kind: 'manual' })}
                  className={`h-12 flex-1 rounded-2xl font-bold ${form.kind === 'manual' ? 'bg-go-gradient text-white' : 'bg-brand-bg'}`}>Benefício manual</button>
              </div>
            </Field>
            {form.kind === 'bonus'
              ? <Field label="Valor do bônus (R$)"><Input inputMode="decimal" value={form.bonus} onChange={(e) => setForm({ ...form, bonus: e.target.value })} placeholder="Ex.: 30,00" /></Field>
              : <Field label="Benefício (texto)"><Input value={form.benefit} onChange={(e) => setForm({ ...form, benefit: e.target.value })} placeholder="Ex.: 1 troca de óleo grátis" /></Field>}
            <Field label="Início"><Input type="datetime-local" value={form.starts} onChange={(e) => setForm({ ...form, starts: e.target.value })} /></Field>
            <Field label="Validade (fim)"><Input type="datetime-local" value={form.ends} onChange={(e) => setForm({ ...form, ends: e.target.value })} /></Field>
            <label className="flex items-center gap-2 pt-6 text-sm font-semibold">
              <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="h-5 w-5 accent-brand-orange" />
              Desafio ativo
            </label>
          </div>
          {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
          <div className="mt-4 flex gap-2">
            <Button size="lg" block loading={busy} disabled={!valid} onClick={save}>
              <Plus className="h-5 w-5" /> {editing ? 'Salvar alterações' : 'Lançar desafio'}
            </Button>
            {editing && <Button size="lg" variant="outline" onClick={reset}>Cancelar</Button>}
          </div>
        </section>

        <section className="card p-5">
          <h2 className="font-display text-lg font-extrabold">Desafios lançados</h2>
          <ul className="mt-2 divide-y divide-black/5">
            {rows.length === 0 && <li className="py-3 text-sm text-brand-muted">Nenhum desafio lançado ainda.</li>}
            {rows.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-3">
                <Trophy className="h-5 w-5 shrink-0 text-brand-orange" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{c.title} {!c.active && <span className="text-xs text-brand-muted">(inativo)</span>}</p>
                  <p className="text-xs text-brand-muted">
                    {c.target_deliveries} entregas · {c.reward_kind === 'bonus' ? `bônus ${brl(c.bonus_cents ?? 0)}` : c.benefit_text}
                    {' · '}até {dateTime(c.ends_at)} · {c.completions_count} completou(aram)
                  </p>
                </div>
                <button type="button" aria-label={`Editar ${c.title}`} onClick={() => startEdit(c)} className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-bg"><Pencil className="h-4 w-4" /></button>
                <button type="button" aria-label={`Apagar ${c.title}`} onClick={() => remove(c)} className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-red-50 text-red-700"><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        </section>

        <section className="card p-5">
          <h2 className="font-display text-lg font-extrabold">Quem completou</h2>
          <ul className="mt-2 divide-y divide-black/5">
            {completions.length === 0 && <li className="py-3 text-sm text-brand-muted">Ninguém completou um desafio ainda.</li>}
            {completions.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{c.courier_name}</p>
                  <p className="text-xs text-brand-muted">{c.challenge_title} · {c.deliveries_count} entregas · {dateTime(c.completed_at)}</p>
                </div>
                {c.bonus_cents != null && <b className="text-emerald-700">+{brl(c.bonus_cents)}</b>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </AdminPage>
  );
}
