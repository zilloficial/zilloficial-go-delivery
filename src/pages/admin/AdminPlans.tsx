import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Bike, Check, Coins, Info, Pencil, Plus, RefreshCw, Save, Trash2, TriangleAlert, Wallet,
} from 'lucide-react';
import { AdminPage } from './AdminLayout';
import { Alert, Badge, Button, Card, Field, Input, Select, Skeleton } from '@/components/ui';
import { apiDelete, apiGet, apiPost, apiPut, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl } from '@/lib/format';
import {
  centsToInput, feeCentsFor, parseMoneyToCents, parsePercentToBps, pctFromBps,
  quoteCustomRecharge, ridesForBalance, validatePackageDraft,
  type MonetizationConfig, type MonetizationPublic, type RechargePackage, type RechargeTier,
} from '@/lib/monetization';
import { cn } from '@/lib/cn';

/**
 * Admin › Planos — onde o dono vê e edita os planos que o app vende:
 * assinatura do entregador e pacotes de créditos do lojista.
 * Tudo persiste nos endpoints de monetização existentes (config
 * versionada + auditoria, pacotes/faixas no banco) e reflete na
 * landing, na recarga do lojista e em Minha Assinatura, que leem
 * /monetization/public e /merchant/recharge/options.
 */

interface PlansConfig extends MonetizationConfig {
  plan_name?: string;
  subscriptions_enabled?: boolean;
  custom_max_unlimited?: boolean;
}

const BADGE_OPTIONS = ['', '⭐ Mais popular', '🔥 Melhor custo-benefício'];

type Msg = { tone: 'green' | 'red'; text: string } | null;

function Toggle({ checked, onChange, label, hint }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      onClick={() => onChange(!checked)}
      className="flex min-h-11 w-full items-center gap-3 rounded-2xl px-1 py-2 text-left">
      <span className={cn('relative h-7 w-12 shrink-0 rounded-full transition',
        checked ? 'bg-go-gradient' : 'bg-black/15')}>
        <span className={cn('absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all',
          checked ? 'left-6' : 'left-1')} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-xs text-brand-muted">{hint}</span>}
      </span>
      <Badge tone={checked ? 'green' : 'gray'} className="ml-auto shrink-0">
        {checked ? 'Ativo' : 'Inativo'}
      </Badge>
    </button>
  );
}

function SectionTitle({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="mb-4 flex items-start gap-3">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-go-gradient text-white shadow-lift">
        {icon}
      </span>
      <div className="min-w-0">
        <h2 className="font-display text-xl font-extrabold leading-tight">{title}</h2>
        <p className="mt-0.5 text-sm text-brand-muted">{text}</p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------- plano entregador */

function CourierPlanSection({ config, onSaved }: {
  config: PlansConfig; onSaved: (c: PlansConfig) => void;
}) {
  const [price, setPrice] = useState(centsToInput(config.subscription_price_cents));
  const [active, setActive] = useState(config.subscriptions_enabled ?? config.toggles?.subscriptions ?? false);
  const [trialOn, setTrialOn] = useState(config.trial_enabled);
  const [trialDays, setTrialDays] = useState(String(config.trial_days));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  useEffect(() => {
    setPrice(centsToInput(config.subscription_price_cents));
    setActive(config.subscriptions_enabled ?? config.toggles?.subscriptions ?? false);
    setTrialOn(config.trial_enabled);
    setTrialDays(String(config.trial_days));
  }, [config]);

  const priceCents = parseMoneyToCents(price);
  const days = Math.floor(Number(trialDays) || 0);
  const valid = priceCents != null && priceCents > 0 && (!trialOn || (days >= 1 && days <= 3650));
  const dirty = priceCents !== config.subscription_price_cents
    || active !== (config.subscriptions_enabled ?? config.toggles?.subscriptions ?? false)
    || trialOn !== config.trial_enabled || days !== config.trial_days;
  const commissionOn = !!config.toggles?.commission;

  const save = async () => {
    if (!valid || priceCents == null) return;
    setBusy(true); setMsg(null);
    try {
      const saved = await apiPut<PlansConfig>('/admin/monetization/config', {
        subscription_price_cents: priceCents,
        subscriptions_enabled: active,
        trial_enabled: trialOn,
        trial_days: trialOn ? days : config.trial_days,
        toggles: { subscriptions: active, trial: trialOn },
        reason: 'Admin Planos: plano do entregador',
      });
      onSaved(saved && typeof saved === 'object' && 'model' in saved ? saved : config);
      setMsg({
        tone: 'green',
        text: 'Plano do entregador salvo e já valendo para novas assinaturas e renovações. '
          + 'Períodos já pagos não mudam.',
      });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <section aria-label="Plano do entregador">
      <SectionTitle icon={<Bike className="h-5 w-5" />} title="Plano do entregador"
        text="Mensalidade para receber chamados. Aparece na landing e em Minha Assinatura do entregador." />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Valor mensal (R$/mês)" hint="Cobrado a cada renovação mensal.">
              <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)}
                aria-label="Valor mensal do plano do entregador" />
            </Field>
            <Field label="Dias grátis" hint={trialOn ? 'Para entregador novo aprovado.' : 'Ligue o período grátis para editar.'}>
              <Input type="number" min={1} max={3650} step={1} value={trialDays} disabled={!trialOn}
                onChange={(e) => setTrialDays(e.target.value)} aria-label="Dias de período grátis" />
            </Field>
          </div>
          <div className="mt-3 divide-y divide-black/5">
            <Toggle checked={active} onChange={setActive} label="Plano ativo"
              hint={active
                ? 'Entregador só recebe chamados com assinatura ativa ou no período grátis.'
                : 'Desativado: entregador recebe chamados sem mensalidade.'} />
            <Toggle checked={trialOn} onChange={setTrialOn} label="Período grátis"
              hint="Dias grátis após a aprovação do cadastro." />
          </div>
          {!valid && (
            <p className="mt-2 text-sm font-medium text-red-600">
              Informe um valor mensal maior que zero{trialOn ? ' e dias grátis entre 1 e 3650' : ''}.
            </p>
          )}
          {commissionOn && (
            <p className="mt-3 flex items-start gap-2 text-xs text-brand-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-orange" />
              A comissão por corrida também está ligada nas Configurações Financeiras — o entregador
              não fica com 100% do frete enquanto ela estiver ativa.
            </p>
          )}
          <Button className="mt-5" size="lg" block loading={busy} disabled={!valid || !dirty} onClick={save}>
            <Save className="h-5 w-5" /> Salvar plano do entregador
          </Button>
          {!dirty && <p className="mt-2 text-center text-xs text-brand-muted">Nenhuma alteração pendente.</p>}
        </Card>

        {/* Prévia do que o entregador vê */}
        <div className="rounded-[2rem] bg-brand-black p-5 text-white shadow-soft sm:p-6" aria-label="Prévia do plano">
          <p className="text-xs font-bold uppercase tracking-wide text-white/55">
            Assinatura do entregador {active ? '' : '· plano desativado'}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <p className="font-display text-4xl font-extrabold">
              {brl(priceCents ?? 0)}<span className="text-base font-semibold text-white/55">/mês</span>
            </p>
            {trialOn && days >= 1 && (
              <span className="rounded-full bg-go-gradient px-3 py-1 text-xs font-bold">
                {days} {days === 1 ? 'dia grátis' : 'dias grátis'} para começar
              </span>
            )}
          </div>
          <ul className="mt-4 space-y-2 text-sm">
            {[
              'Cadastro gratuito — você só assina para receber chamados',
              commissionOn ? 'Frete com a comissão configurada por corrida' : '100% do frete é seu, sem comissão por corrida',
              'Entregas ilimitadas durante a assinatura',
              ...(trialOn && days >= 1
                ? [`Período grátis de ${days} ${days === 1 ? 'dia' : 'dias'} após a aprovação`] : []),
            ].map((line) => (
              <li key={line} className="flex items-start gap-2.5">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-orange" />{line}
              </li>
            ))}
          </ul>
          <p className="mt-4 border-t border-white/10 pt-3 text-xs text-white/55">
            É assim que o plano aparece para o entregador na landing e em Minha Assinatura.
          </p>
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------- pacotes lojista */

interface PackageDraft { name: string; amount: string; feePct: string; badge: string; active: boolean }

const draftFrom = (p: RechargePackage): PackageDraft => ({
  name: p.name,
  amount: centsToInput(p.amount_cents),
  feePct: String(p.fee_bps / 100).replace('.', ','),
  badge: p.badge ?? '',
  active: p.active !== false,
});

function PackageCard({ pkg, baseFare, otherActiveAmounts, onChanged, notify }: {
  pkg: RechargePackage;
  baseFare: number;
  otherActiveAmounts: number[];
  onChanged: () => Promise<void>;
  notify: (m: Msg) => void;
}) {
  const [draft, setDraft] = useState<PackageDraft>(() => draftFrom(pkg));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!editing) setDraft(draftFrom(pkg)); }, [pkg, editing]);

  const amount = parseMoneyToCents(draft.amount);
  const feeBps = parsePercentToBps(draft.feePct);
  const fee = amount != null && feeBps != null ? feeCentsFor(amount, feeBps) : 0;
  const balance = amount != null ? amount - fee : 0;
  const rides = ridesForBalance(balance, baseFare);
  const problem = validatePackageDraft({
    name: draft.name, amountCents: amount, feeBps,
    otherActiveAmounts: draft.active ? otherActiveAmounts : [],
  });
  const badgeOptions = BADGE_OPTIONS.includes(draft.badge)
    ? BADGE_OPTIONS : [...BADGE_OPTIONS, draft.badge];

  const put = async (patch: Partial<PackageDraft>, success: string) => {
    const d = { ...draft, ...patch };
    const a = parseMoneyToCents(d.amount);
    const f = parsePercentToBps(d.feePct);
    if (a == null || f == null) return;
    setBusy(true);
    try {
      await apiPut(`/admin/monetization/packages/${encodeURIComponent(pkg.id)}`, {
        name: d.name.trim(), amount_cents: a, fee_bps: f,
        badge: d.badge || null, sort: pkg.sort ?? 0, active: d.active,
        reason: 'Admin Planos: pacote de créditos',
      });
      notify({ tone: 'green', text: success });
      setEditing(false);
      await onChanged();
    } catch (e) { notify({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  const remove = async () => {
    if (!confirm(`Remover o pacote "${pkg.name}" da vitrine do lojista? Saldos e recargas já feitas não são afetados.`)) return;
    setBusy(true);
    try {
      await apiDelete(`/admin/monetization/packages/${encodeURIComponent(pkg.id)}`);
      notify({ tone: 'green', text: `Pacote "${pkg.name}" removido da vitrine.` });
      await onChanged();
    } catch (e) { notify({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <Card className={cn('relative flex flex-col p-5', draft.active ? '' : 'opacity-75')}>
      {draft.badge && (
        <span className="absolute -top-3 left-4 max-w-[calc(100%-2rem)] truncate rounded-full bg-go-gradient px-2.5 py-1 text-[11px] font-bold text-white">
          {draft.badge}
        </span>
      )}
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate font-bold">{draft.name || 'Pacote'}</p>
        <Badge tone={draft.active ? 'green' : 'gray'}>{draft.active ? 'Ativo' : 'Inativo'}</Badge>
      </div>
      <p className="mt-1 font-display text-3xl font-extrabold text-brand-orange">{brl(amount ?? 0)}</p>
      <dl className="mt-3 space-y-1 text-sm">
        <div className="flex justify-between gap-2">
          <dt className="text-brand-muted">Taxa inclusa ({feeBps != null ? pctFromBps(feeBps) : '—'})</dt>
          <dd>{brl(fee)}</dd>
        </div>
        <div className="flex justify-between gap-2 font-bold">
          <dt>Saldo p/ lojista</dt><dd>{brl(balance)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-brand-muted">Rende até</dt>
          <dd className="font-semibold">{rides} {rides === 1 ? 'corrida' : 'corridas'}</dd>
        </div>
      </dl>

      {editing ? (
        <div className="mt-4 space-y-3 border-t border-black/5 pt-4">
          <Field label="Nome do pacote">
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              aria-label="Nome do pacote" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Valor pago (R$)">
              <Input inputMode="decimal" value={draft.amount}
                onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
                aria-label="Valor pago pelo lojista" />
            </Field>
            <Field label="Taxa inclusa (%)">
              <Input inputMode="decimal" value={draft.feePct}
                onChange={(e) => setDraft({ ...draft, feePct: e.target.value })}
                aria-label="Taxa inclusa em percentual" />
            </Field>
          </div>
          <Field label="Selo">
            <Select value={draft.badge} onChange={(e) => setDraft({ ...draft, badge: e.target.value })}
              aria-label="Selo do pacote">
              {badgeOptions.map((b) => (
                <option key={b || 'nenhum'} value={b}>{b || 'Nenhum'}</option>
              ))}
            </Select>
          </Field>
          {problem && <p className="text-sm font-medium text-red-600">{problem}</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11 flex-1" loading={busy} disabled={!!problem}
              onClick={() => put({}, `Pacote "${draft.name.trim()}" salvo e já valendo para novas recargas.`)}>
              <Save className="h-4 w-4" /> Salvar
            </Button>
            <Button variant="outline" className="min-h-11"
              onClick={() => { setDraft(draftFrom(pkg)); setEditing(false); }}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-black/5 pt-4">
          <Button variant="outline" className="min-h-11 flex-1" disabled={busy}
            onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4" /> Editar
          </Button>
          <Button variant="outline" className="min-h-11 flex-1" loading={busy}
            onClick={() => put({ active: !draft.active },
              draft.active
                ? `Pacote "${pkg.name}" desativado — some da vitrine do lojista.`
                : `Pacote "${pkg.name}" ativado na vitrine do lojista.`)}>
            {draft.active ? 'Desativar' : 'Ativar'}
          </Button>
          {draft.active && (
            <Button variant="danger" className="min-h-11" disabled={busy} onClick={remove}
              aria-label={`Remover pacote ${pkg.name}`}>
              <Trash2 className="h-4 w-4" /> Remover
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function NewPackageCard({ baseFare, activeAmounts, nextSort, onChanged, notify }: {
  baseFare: number;
  activeAmounts: number[];
  nextSort: number;
  onChanged: () => Promise<void>;
  notify: (m: Msg) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PackageDraft>({ name: '', amount: '', feePct: '', badge: '', active: true });
  const [busy, setBusy] = useState(false);
  const amount = parseMoneyToCents(draft.amount);
  const feeBps = parsePercentToBps(draft.feePct);
  const fee = amount != null && feeBps != null ? feeCentsFor(amount, feeBps) : 0;
  const balance = amount != null ? amount - fee : 0;
  const problem = validatePackageDraft({
    name: draft.name, amountCents: amount, feeBps, otherActiveAmounts: activeAmounts,
  });

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="grid min-h-44 place-items-center rounded-[2rem] border-2 border-dashed border-black/15 bg-white/60 p-5 text-center transition hover:border-brand-orange/60">
        <span>
          <Plus className="mx-auto h-8 w-8 text-brand-orange" />
          <span className="mt-2 block font-display font-extrabold">Adicionar pacote</span>
          <span className="mt-0.5 block text-sm text-brand-muted">Novo valor de recarga para o lojista</span>
        </span>
      </button>
    );
  }

  const create = async () => {
    if (problem || amount == null || feeBps == null) return;
    setBusy(true);
    try {
      await apiPost('/admin/monetization/packages', {
        name: draft.name.trim(), amount_cents: amount, fee_bps: feeBps,
        badge: draft.badge || null, sort: nextSort, active: true,
        reason: 'Admin Planos: novo pacote de créditos',
      });
      notify({ tone: 'green', text: `Pacote "${draft.name.trim()}" criado e já na vitrine do lojista.` });
      setDraft({ name: '', amount: '', feePct: '', badge: '', active: true });
      setOpen(false);
      await onChanged();
    } catch (e) { notify({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <Card className="flex flex-col p-5">
      <p className="font-display text-lg font-extrabold">Novo pacote</p>
      <div className="mt-3 space-y-3">
        <Field label="Nome do pacote">
          <Input value={draft.name} placeholder="Ex.: GO PLUS 2" aria-label="Nome do novo pacote"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Valor pago (R$)">
            <Input inputMode="decimal" value={draft.amount} placeholder="300,00" aria-label="Valor do novo pacote"
              onChange={(e) => setDraft({ ...draft, amount: e.target.value })} />
          </Field>
          <Field label="Taxa inclusa (%)">
            <Input inputMode="decimal" value={draft.feePct} placeholder="7,5" aria-label="Taxa do novo pacote"
              onChange={(e) => setDraft({ ...draft, feePct: e.target.value })} />
          </Field>
        </div>
        <Field label="Selo">
          <Select value={draft.badge} aria-label="Selo do novo pacote"
            onChange={(e) => setDraft({ ...draft, badge: e.target.value })}>
            {BADGE_OPTIONS.map((b) => <option key={b || 'nenhum'} value={b}>{b || 'Nenhum'}</option>)}
          </Select>
        </Field>
      </div>
      <dl className="mt-4 space-y-1 rounded-2xl bg-brand-bg p-3.5 text-sm">
        <div className="flex justify-between"><dt className="text-brand-muted">Saldo p/ lojista</dt>
          <dd className="font-bold">{brl(balance)}</dd></div>
        <div className="flex justify-between"><dt className="text-brand-muted">Rende até</dt>
          <dd className="font-semibold">{ridesForBalance(balance, baseFare)} corridas</dd></div>
      </dl>
      {problem && (draft.name || draft.amount || draft.feePct) && (
        <p className="mt-2 text-sm font-medium text-red-600">{problem}</p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button className="min-h-11 flex-1" loading={busy} disabled={!!problem} onClick={create}>
          <Plus className="h-4 w-4" /> Criar pacote
        </Button>
        <Button variant="outline" className="min-h-11" onClick={() => setOpen(false)}>Cancelar</Button>
      </div>
    </Card>
  );
}

/* -------------------------------------------------- recarga personalizada */

function CustomRechargeSection({ config, tiers, baseFare, onSaved, notify }: {
  config: PlansConfig;
  tiers: RechargeTier[];
  baseFare: number;
  onSaved: () => Promise<void>;
  notify: (m: Msg) => void;
}) {
  const [min, setMin] = useState(centsToInput(config.custom_min_cents));
  const [max, setMax] = useState(config.custom_max_unlimited ? '' : centsToInput(config.custom_max_cents));
  const [rows, setRows] = useState(() => tiers.map((t) => ({
    min: centsToInput(t.min_cents),
    max: t.max_cents == null ? '' : centsToInput(t.max_cents),
    feePct: String(t.fee_bps / 100).replace('.', ','),
  })));
  const [sample, setSample] = useState('100,00');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMin(centsToInput(config.custom_min_cents));
    setMax(config.custom_max_unlimited ? '' : centsToInput(config.custom_max_cents));
  }, [config]);
  useEffect(() => {
    setRows(tiers.map((t) => ({
      min: centsToInput(t.min_cents),
      max: t.max_cents == null ? '' : centsToInput(t.max_cents),
      feePct: String(t.fee_bps / 100).replace('.', ','),
    })));
  }, [tiers]);

  const minCents = parseMoneyToCents(min);
  const maxCents = max.trim() ? parseMoneyToCents(max) : null;
  const parsedTiers: RechargeTier[] = rows.map((r) => ({
    min_cents: parseMoneyToCents(r.min) ?? -1,
    max_cents: r.max.trim() ? parseMoneyToCents(r.max) : null,
    fee_bps: parsePercentToBps(r.feePct) ?? -1,
  }));
  const tiersValid = parsedTiers.length > 0 && parsedTiers.every((t) =>
    t.min_cents >= 0 && (t.max_cents == null || t.max_cents >= t.min_cents)
    && t.fee_bps >= 0 && t.fee_bps < 10000);
  const valid = minCents != null && minCents > 0
    && (maxCents == null || maxCents >= minCents) && tiersValid;

  const sampleCents = parseMoneyToCents(sample) ?? 0;
  const quote = quoteCustomRecharge(sampleCents, parsedTiers.filter((t) => t.min_cents >= 0), true);

  const save = async () => {
    if (!valid || minCents == null) return;
    setBusy(true);
    try {
      await apiPut('/admin/monetization/config', {
        custom_min_cents: minCents, custom_max_cents: maxCents,
        reason: 'Admin Planos: recarga personalizada',
      });
      await apiPut('/admin/monetization/tiers', {
        tiers: parsedTiers, reason: 'Admin Planos: faixas da recarga personalizada',
      });
      notify({ tone: 'green', text: 'Recarga personalizada salva e já valendo para novas recargas.' });
      await onSaved();
    } catch (e) {
      notify({
        tone: 'red',
        text: `${errorMessage(e)} Confira os valores — parte pode ter sido salva; recarregue a aba para ver o estado atual.`,
      });
    }
    setBusy(false);
  };

  return (
    <Card className="p-5">
      <h3 className="font-display text-lg font-extrabold">Recarga personalizada</h3>
      <p className="mt-1 text-sm text-brand-muted">
        Valor livre que o lojista digita, com taxa por faixa (maior recarga, menor taxa).
        Deixe o máximo vazio para não ter teto; na última faixa, máximo vazio = sem teto.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Valor mínimo (R$)">
          <Input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)}
            aria-label="Valor mínimo da recarga personalizada" />
        </Field>
        <Field label="Valor máximo (R$, vazio = sem teto)">
          <Input inputMode="decimal" value={max} placeholder="Sem teto"
            onChange={(e) => setMax(e.target.value)}
            aria-label="Valor máximo da recarga personalizada" />
        </Field>
      </div>

      <div className="mt-5 space-y-3">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr] items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto] sm:gap-3">
            <Field label={i === 0 ? 'De (R$)' : undefined}>
              <Input inputMode="decimal" value={r.min} aria-label={`Faixa ${i + 1}: valor inicial`}
                onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, min: e.target.value } : x))} />
            </Field>
            <Field label={i === 0 ? 'Até (R$)' : undefined}>
              <Input inputMode="decimal" value={r.max} placeholder="Sem teto" aria-label={`Faixa ${i + 1}: valor final`}
                onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, max: e.target.value } : x))} />
            </Field>
            <Field label={i === 0 ? 'Taxa (%)' : undefined} className="col-span-2 sm:col-span-1">
              <Input inputMode="decimal" value={r.feePct} aria-label={`Faixa ${i + 1}: taxa percentual`}
                onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, feePct: e.target.value } : x))} />
            </Field>
            <Button variant="danger" size="icon" className="col-span-2 min-h-11 w-full sm:col-span-1 sm:w-11"
              aria-label={`Remover faixa ${i + 1}`}
              onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        {!rows.length && <p className="text-sm text-brand-muted">Nenhuma faixa cadastrada.</p>}
      </div>

      <div className="mt-5 grid gap-4 rounded-2xl bg-brand-bg p-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="Simular recarga de (R$)">
          <Input inputMode="decimal" value={sample} onChange={(e) => setSample(e.target.value)}
            aria-label="Valor para simular a recarga personalizada" />
        </Field>
        <p className="text-sm">
          Taxa {pctFromBps(quote.fee_bps)} ({brl(quote.fee_cents)}) · saldo{' '}
          <strong>{brl(quote.credits_cents)}</strong> · até{' '}
          <strong>{ridesForBalance(quote.credits_cents, baseFare)} corridas</strong>
        </p>
      </div>

      {!valid && (
        <p className="mt-3 text-sm font-medium text-red-600">
          Confira: mínimo maior que zero, máximo maior que o mínimo, faixas sem sobreposição
          e taxa entre 0% e menos de 100%.
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button variant="outline" className="min-h-11"
          onClick={() => setRows([...rows, { min: '', max: '', feePct: '' }])}>
          <Plus className="h-4 w-4" /> Adicionar faixa
        </Button>
        <Button className="min-h-11" loading={busy} disabled={!valid} onClick={save}>
          <Save className="h-4 w-4" /> Salvar recarga personalizada
        </Button>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ página */

export default function AdminPlans() {
  const [config, setConfig] = useState<PlansConfig | null>(null);
  const [packages, setPackages] = useState<RechargePackage[]>([]);
  const [tiers, setTiers] = useState<RechargeTier[]>([]);
  const [baseFare, setBaseFare] = useState(800);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [cfg, pkgs, trs, pub] = await Promise.all([
        apiGet<PlansConfig>('/admin/monetization/config'),
        apiGet<unknown>('/admin/monetization/packages'),
        apiGet<unknown>('/admin/monetization/tiers'),
        apiGet<MonetizationPublic>('/monetization/public', { auth: false }).catch(() => null),
      ]);
      setConfig(cfg);
      setPackages(unwrapList<RechargePackage>(pkgs, 'items', 'packages')
        .slice().sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.amount_cents - b.amount_cents));
      setTiers(unwrapList<RechargeTier>(trs, 'items', 'tiers'));
      if (pub?.recharge?.base_fare_cents) setBaseFare(pub.recharge.base_fare_cents);
    } catch (e) { setError(errorMessage(e)); }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const activeAmounts = useMemo(
    () => packages.filter((p) => p.active !== false).map((p) => p.amount_cents),
    [packages],
  );
  const nextSort = useMemo(
    () => packages.reduce((m, p) => Math.max(m, p.sort ?? 0), 0) + 1,
    [packages],
  );

  return (
    <AdminPage title="Planos"
      subtitle="Plano do entregador e pacotes de créditos do lojista — edite aqui e vale no app inteiro.">
      <Alert tone="orange" icon={<Info className="mt-0.5 h-5 w-5 shrink-0 text-brand-orange" />}>
        Alterações valem <strong>só para novas compras e cobranças</strong>: saldos já creditados e
        períodos de assinatura já pagos não mudam. Modelo de monetização e demais liga/desliga ficam em{' '}
        <Link to="/admin/monetizacao" className="font-bold underline">Configurações Financeiras</Link>.
      </Alert>

      {msg && <div className="mt-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      {loading ? (
        <div className="mt-6 space-y-4"><Skeleton className="h-64" /><Skeleton className="h-96" /></div>
      ) : error || !config ? (
        <Card className="mt-6 text-center">
          <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
          <p className="mt-2 font-bold">Não foi possível carregar os planos</p>
          <p className="mt-1 text-sm text-brand-muted">{error}</p>
          <Button className="mt-4 min-h-11" onClick={load}>
            <RefreshCw className="h-4 w-4" /> Tentar novamente
          </Button>
        </Card>
      ) : (
        <div className="mt-8 space-y-12">
          <CourierPlanSection config={config} onSaved={setConfig} />

          <section aria-label="Créditos do lojista">
            <SectionTitle icon={<Wallet className="h-5 w-5" />} title="Créditos do lojista"
              text="Pacotes de recarga com taxa inclusa no valor pago. Aparecem na landing e na tela de recarga do lojista. “Até X corridas” usa a tarifa mínima vigente." />
            <div className="grid gap-5 pt-3 sm:grid-cols-2 xl:grid-cols-3">
              {packages.map((p) => (
                <PackageCard key={p.id} pkg={p} baseFare={baseFare}
                  otherActiveAmounts={activeAmounts.filter((a) => a !== p.amount_cents
                    || packages.filter((x) => x.active !== false && x.amount_cents === a).length > 1)}
                  onChanged={load} notify={setMsg} />
              ))}
              <NewPackageCard baseFare={baseFare} activeAmounts={activeAmounts}
                nextSort={nextSort} onChanged={load} notify={setMsg} />
            </div>
            {!packages.length && (
              <p className="mt-3 flex items-center gap-2 text-sm text-brand-muted">
                <Coins className="h-4 w-4 text-brand-orange" />
                Nenhum pacote cadastrado ainda — crie o primeiro no cartão acima.
              </p>
            )}
            <div className="mt-6">
              <CustomRechargeSection config={config} tiers={tiers} baseFare={baseFare}
                onSaved={load} notify={setMsg} />
            </div>
          </section>
        </div>
      )}
    </AdminPage>
  );
}
