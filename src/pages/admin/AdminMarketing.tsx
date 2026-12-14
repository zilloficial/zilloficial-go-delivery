import { useCallback, useEffect, useState } from 'react';
import { ImagePlus, Megaphone, Pencil, Plus, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Chips, Field, Input, Select, Sheet, Skeleton, Textarea } from '@/components/ui';
import { BannerCard } from '@/components/BannerCarousel';
import { apiDelete, apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { publicUrl, uploadFile } from '@/lib/storage';
import { brl, dateTime } from '@/lib/format';
import { AdminPage } from './AdminLayout';

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : '');
const reais = (cents: number | null | undefined) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));
const toCents = (v: string) => (v.trim() === '' ? null : Math.round(Number(v.replace(/\./g, '').replace(',', '.')) * 100));

// ======================= PROMOÇÕES
interface Promo {
  id: string; code: string; title: string; description: string | null; discount_type: 'percent' | 'fixed'; discount_value: number;
  max_discount_cents: number | null; min_total_cents: number; starts_at: string; ends_at: string | null; max_uses: number | null;
  max_uses_per_merchant: number | null; first_delivery_only: boolean; active: boolean; uses: number; discount_total_cents: number;
}
const emptyPromo = { id: '', code: '', title: '', description: '', discount_type: 'percent' as const, value: '10', max_discount: '', min_total: '', starts_at: '', ends_at: '', max_uses: '', max_uses_per_merchant: '1', first_delivery_only: false, active: true };

export function AdminPromotions() {
  const [rows, setRows] = useState<Promo[] | null>(null);
  const [form, setForm] = useState<typeof emptyPromo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiGet<{ promotions: Promo[] }>('/admin/promotions').then((r) => setRows(r.promotions ?? [])).catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);
  const edit = (p: Promo) => setForm({
    id: p.id, code: p.code, title: p.title, description: p.description ?? '', discount_type: p.discount_type,
    value: p.discount_type === 'percent' ? String(p.discount_value / 100) : reais(p.discount_value),
    max_discount: reais(p.max_discount_cents), min_total: p.min_total_cents ? reais(p.min_total_cents) : '', starts_at: toLocal(p.starts_at), ends_at: toLocal(p.ends_at),
    max_uses: p.max_uses ? String(p.max_uses) : '', max_uses_per_merchant: p.max_uses_per_merchant ? String(p.max_uses_per_merchant) : '', first_delivery_only: p.first_delivery_only, active: p.active,
  } as typeof emptyPromo);
  const save = async () => {
    if (!form) return;
    setBusy(true); setErr(null);
    const value = form.discount_type === 'percent' ? Math.round(Number(form.value.replace(',', '.')) * 100) : toCents(form.value);
    try {
      if (!value || value <= 0) throw new Error('Informe o valor do desconto');
      await apiPost('/admin/promotions', {
        id: form.id || null, code: form.code, title: form.title, description: form.description, discount_type: form.discount_type, discount_value: value,
        max_discount_cents: toCents(form.max_discount) ?? '', min_total_cents: toCents(form.min_total) ?? '', starts_at: fromLocal(form.starts_at), ends_at: fromLocal(form.ends_at),
        max_uses: form.max_uses, max_uses_per_merchant: form.max_uses_per_merchant, first_delivery_only: form.first_delivery_only, active: form.active,
      });
      setForm(null); load();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const toggle = async (p: Promo) => {
    const { uses: _u, discount_total_cents: _d, ...rest } = p; void _u; void _d;
    await apiPost('/admin/promotions', { ...rest, active: !p.active }).catch((e) => alert(errorMessage(e)));
    load();
  };
  const now = Date.now();
  return (
    <AdminPage title="Promoções" subtitle="Cupons de desconto no frete para lojistas. O desconto sai da comissão da GO: o motoboy sempre recebe o valor cheio."
      actions={<Button onClick={() => { setErr(null); setForm({ ...emptyPromo }); }}><Plus className="h-4 w-4" />Nova promoção</Button>}>
      <div className="grid gap-3 md:grid-cols-2">
        {!rows ? <Skeleton className="h-32" /> : rows.length === 0 ? <p className="card p-6 text-sm text-brand-muted md:col-span-2">Nenhuma promoção criada. Crie um cupom e divulgue com um banner.</p> : rows.map((p) => {
          const live = p.active && new Date(p.starts_at).getTime() <= now && (!p.ends_at || new Date(p.ends_at).getTime() > now);
          return (
            <div key={p.id} className="card p-4">
              <div className="flex items-start justify-between gap-3">
                <div><p className="font-mono text-lg font-extrabold tracking-wider text-brand-orange">{p.code}</p><p className="font-semibold">{p.title}</p></div>
                <Badge tone={live ? 'green' : 'gray'}>{live ? 'Ativa' : p.active ? 'Fora do período' : 'Pausada'}</Badge>
              </div>
              <p className="mt-2 text-sm text-brand-muted">
                {p.discount_type === 'percent' ? `${p.discount_value / 100}% de desconto` : `${brl(p.discount_value)} de desconto`}
                {p.max_discount_cents ? ` · até ${brl(p.max_discount_cents)}` : ''}{p.min_total_cents ? ` · mínimo ${brl(p.min_total_cents)}` : ''}
                {p.first_delivery_only ? ' · só 1ª entrega' : ''}
              </p>
              <p className="mt-1 text-xs text-brand-muted">{dateTime(p.starts_at)} até {p.ends_at ? dateTime(p.ends_at) : 'sem fim'} · usos {p.uses ?? 0}{p.max_uses ? `/${p.max_uses}` : ''} · descontado {brl(p.discount_total_cents ?? 0)}</p>
              <div className="mt-3 flex gap-2">
                <Button variant="outline" size="sm" onClick={() => { setErr(null); edit(p); }}><Pencil className="h-4 w-4" />Editar</Button>
                <Button variant="ghost" size="sm" onClick={() => toggle(p)}>{p.active ? 'Pausar' : 'Reativar'}</Button>
              </div>
            </div>
          );
        })}
      </div>
      <Sheet open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Editar promoção' : 'Nova promoção'} full>
        {form && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Código do cupom" hint="Letras, números, - e _"><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} className="font-mono uppercase" /></Field>
              <Field label="Título"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Primeira entrega com desconto" /></Field>
            </div>
            <Field label="Descrição (interna)"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Field label="Tipo de desconto"><Chips value={form.discount_type} onChange={(v) => setForm({ ...form, discount_type: v as 'percent' })} options={[{ value: 'percent', label: 'Porcentagem' }, { value: 'fixed', label: 'Valor fixo (R$)' }]} /></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label={form.discount_type === 'percent' ? 'Desconto (%)' : 'Desconto (R$)'}><Input inputMode="decimal" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /></Field>
              <Field label="Teto (R$)"><Input inputMode="decimal" value={form.max_discount} onChange={(e) => setForm({ ...form, max_discount: e.target.value })} placeholder="opcional" /></Field>
              <Field label="Mínimo da entrega (R$)"><Input inputMode="decimal" value={form.min_total} onChange={(e) => setForm({ ...form, min_total: e.target.value })} placeholder="opcional" /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Início"><Input type="datetime-local" value={form.starts_at} onChange={(e) => setForm({ ...form, starts_at: e.target.value })} /></Field>
              <Field label="Fim"><Input type="datetime-local" value={form.ends_at} onChange={(e) => setForm({ ...form, ends_at: e.target.value })} /></Field>
              <Field label="Limite total de usos"><Input inputMode="numeric" value={form.max_uses} onChange={(e) => setForm({ ...form, max_uses: e.target.value.replace(/\D/g, '') })} placeholder="ilimitado" /></Field>
              <Field label="Usos por lojista"><Input inputMode="numeric" value={form.max_uses_per_merchant} onChange={(e) => setForm({ ...form, max_uses_per_merchant: e.target.value.replace(/\D/g, '') })} placeholder="ilimitado" /></Field>
            </div>
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={form.first_delivery_only} onChange={(e) => setForm({ ...form, first_delivery_only: e.target.checked })} />Válido só para a primeira entrega do lojista</label>
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />Ativa</label>
            <Alert tone="gray">O desconto é limitado à comissão da GO em cada entrega, para o motoboy nunca receber menos.</Alert>
            {err && <Alert tone="red">{err}</Alert>}
            <Button block size="lg" loading={busy} onClick={save}>Salvar promoção</Button>
          </div>
        )}
      </Sheet>
    </AdminPage>
  );
}

// ======================= BANNERS
export interface Banner { id: string; title: string; subtitle: string | null; image_path: string | null; cta_label: string | null; link_url: string | null; audience: string; starts_at: string; ends_at: string | null; sort: number; active: boolean }
const AUD: Record<string, string> = { merchants: 'Lojistas', couriers: 'Motoboys', landing: 'Landing page', all: 'Todos os usuários' };
const emptyBanner = { id: '', title: '', subtitle: '', image_path: '', cta_label: '', link_url: '', audience: 'merchants', starts_at: '', ends_at: '', sort: '0', active: true };

export function AdminBanners() {
  const [rows, setRows] = useState<Banner[] | null>(null);
  const [form, setForm] = useState<typeof emptyBanner | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { apiGet<{ banners: Banner[] }>('/admin/banners').then((r) => setRows(r.banners ?? [])).catch(() => setRows([])); }, []);
  useEffect(load, [load]);
  const upload = async (f?: File) => {
    if (!f || !form) return;
    setBusy(true); setErr(null);
    try { const path = await uploadFile('banners', `banner-${Date.now()}.jpg`, f); setForm({ ...form, image_path: path }); }
    catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const save = async () => {
    if (!form) return;
    setBusy(true); setErr(null);
    try {
      if (form.title.trim().length < 3) throw new Error('Informe o título');
      if (form.link_url && !/^(https:\/\/|\/)/.test(form.link_url)) throw new Error('O link deve começar com https:// ou /');
      await apiPost('/admin/banners', { ...form, id: form.id || null, starts_at: fromLocal(form.starts_at), ends_at: fromLocal(form.ends_at), sort: Number(form.sort) || 0 });
      setForm(null); load();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const remove = async (b: Banner) => { if (confirm(`Excluir o banner "${b.title}"?`)) { await apiDelete(`/admin/banners/${b.id}`).catch((e) => alert(errorMessage(e))); load(); } };
  return (
    <AdminPage title="Banners" subtitle="Aparecem no painel do lojista, do motoboy ou na landing page, conforme o público."
      actions={<Button onClick={() => { setErr(null); setForm({ ...emptyBanner }); }}><Plus className="h-4 w-4" />Novo banner</Button>}>
      <div className="grid gap-4 md:grid-cols-2">
        {!rows ? <Skeleton className="h-40" /> : rows.length === 0 ? <p className="card p-6 text-sm text-brand-muted md:col-span-2">Nenhum banner criado.</p> : rows.map((b) => (
          <div key={b.id} className="card p-3">
            <BannerCard b={b} preview />
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <Badge tone="orange">{AUD[b.audience]}</Badge>
              <Badge tone={b.active ? 'green' : 'gray'}>{b.active ? 'Ativo' : 'Pausado'}</Badge>
              <span className="text-brand-muted">{dateTime(b.starts_at)} → {b.ends_at ? dateTime(b.ends_at) : 'sem fim'}</span>
              <span className="flex-1" />
              <Button variant="outline" size="sm" onClick={() => { setErr(null); setForm({ id: b.id, title: b.title, subtitle: b.subtitle ?? '', image_path: b.image_path ?? '', cta_label: b.cta_label ?? '', link_url: b.link_url ?? '', audience: b.audience, starts_at: toLocal(b.starts_at), ends_at: toLocal(b.ends_at), sort: String(b.sort), active: b.active }); }}><Pencil className="h-4 w-4" /></Button>
              <Button variant="danger" size="sm" onClick={() => remove(b)}><Trash2 className="h-4 w-4" /></Button>
            </div>
          </div>
        ))}
      </div>
      <Sheet open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Editar banner' : 'Novo banner'} full>
        {form && (
          <div className="space-y-3">
            <BannerCard b={{ id: 'preview', title: form.title, subtitle: form.subtitle || null, image_path: form.image_path || null, cta_label: form.cta_label || null, link_url: form.link_url || null }} preview />
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-black/10 p-4 text-sm font-medium hover:bg-brand-bg">
              <ImagePlus className="h-5 w-5 text-brand-orange" />{form.image_path ? 'Trocar imagem' : 'Enviar imagem (opcional, 1200×500 recomendado)'}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
            </label>
            <Field label="Título"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={80} /></Field>
            <Field label="Subtítulo"><Input value={form.subtitle} onChange={(e) => setForm({ ...form, subtitle: e.target.value })} maxLength={140} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Texto do botão"><Input value={form.cta_label} onChange={(e) => setForm({ ...form, cta_label: e.target.value })} placeholder="Ex.: Usar cupom" /></Field>
              <Field label="Link" hint="https://… ou /lojista?nova=1"><Input value={form.link_url} onChange={(e) => setForm({ ...form, link_url: e.target.value })} /></Field>
            </div>
            <Field label="Público"><Select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>{Object.entries(AUD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Início"><Input type="datetime-local" value={form.starts_at} onChange={(e) => setForm({ ...form, starts_at: e.target.value })} /></Field>
              <Field label="Fim"><Input type="datetime-local" value={form.ends_at} onChange={(e) => setForm({ ...form, ends_at: e.target.value })} /></Field>
              <Field label="Ordem"><Input inputMode="numeric" value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value.replace(/\D/g, '') })} /></Field>
            </div>
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-orange" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />Ativo</label>
            {err && <Alert tone="red">{err}</Alert>}
            <Button block size="lg" loading={busy} onClick={save}>Salvar banner</Button>
          </div>
        )}
      </Sheet>
    </AdminPage>
  );
}

export const bannerImage = (b: Pick<Banner, 'image_path'>) => publicUrl('banners', b.image_path);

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
      <div className="card max-w-xl space-y-4 p-5">
        <Field label="Para quem"><Chips value={audience} onChange={setAudience} options={[{ value: 'couriers', label: 'Motoboys' }, { value: 'merchants', label: 'Lojistas' }, { value: 'all', label: 'Todos' }]} /></Field>
        <Field label="Título"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Bônus de chuva hoje" /></Field>
        <Field label="Mensagem"><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} /></Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button size="lg" loading={busy} disabled={title.trim().length < 3 || body.trim().length < 3} onClick={send}><Megaphone className="h-4 w-4" />Enviar aviso</Button>
      </div>
    </AdminPage>
  );
}
