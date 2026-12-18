import { useCallback, useEffect, useState } from 'react';
import {
  Bike, CalendarClock, Check, Copy, Landmark, PiggyBank, RefreshCw, Search, TriangleAlert, Wallet,
} from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Select, Skeleton } from '@/components/ui';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, maskCPF, onlyDigits } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Pagination, usePagination } from '@/components/Pagination';
import {
  accumulatingOnly, applyConfirmedPayout, cycleLabel, dueQueue, remainingDue, searchHistory,
} from '@/lib/payoutFlow';
import { WooviCard } from './WooviCard';

/**
 * Repasses semanais (etapa B): o ciclo fecha no dia configurado e congela
 * o devido de cada motoboy; entregas depois do fechamento acumulam no
 * ciclo novo. O Admin paga o Pix manualmente no app InfinitePay e
 * confirma aqui — só então o devido zera, sem tocar no ciclo atual.
 */

interface DuePayout {
  id: string; amount_cents: number; woovi_amount_cents?: number;
  manual_amount_cents?: number; manual_confirmed_at?: string | null;
  deliveries_count: number; status: string;
  method: string; period_start: string; period_end: string;
  cycle_start_at: string | null; cycle_end_at: string | null;
  closed_at: string | null; confirmed_at: string | null; created_at: string;
}
interface CourierRow {
  courier_id: string; name: string; email: string | null;
  pix_key: string | null; pix_key_type: string | null; pix_holder_name: string | null;
  payout_terms_accepted_at: string | null;
  wallet_cents: number; due_cents: number; due_payouts: DuePayout[];
  accumulating_cents: number; accumulating_deliveries: number; total_cents: number;
}
interface ManualWithdrawRequest {
  id: string; courier_id: string; courier_name: string;
  amount_cents: number; fee_cents: number; net_cents: number; status: string;
  requested_at: string | null; decided_at: string | null;
  decision_note: string | null;
  pix_key: string | null; pix_key_type: string | null;
  pix_holder_name: string | null;
}
interface PayoutsView {
  manual_withdraw_requests?: ManualWithdrawRequest[];
  close_weekday: number; close_weekday_label: string;
  cycle_start_at: string; next_close_at: string;
  totals: { due_cents: number; due_couriers: number; accumulating_cents: number; wallet_cents: number };
  couriers: CourierRow[];
  history: (DuePayout & { courier_id: string; courier_name: string })[];
}

const WEEKDAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const pixLabel = (c: CourierRow) => {
  if (!c.pix_key) return null;
  return c.pix_key_type === 'cpf' && onlyDigits(c.pix_key).length === 11
    ? maskCPF(c.pix_key) : c.pix_key;
};

export function PayoutsTab() {
  const [data, setData] = useState<PayoutsView | null>(null);
  const [dueSearch, setDueSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const filteredHistory = searchHistory(data?.history ?? [], historySearch);
  const historyPage = usePagination(filteredHistory, [historySearch]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [weekday, setWeekday] = useState<number | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const view = await apiGet<PayoutsView>('/admin/monetization/payouts');
      setData(view);
      setWeekday(view.close_weekday);
    } catch (e) { setError(errorMessage(e)); }
    if (!silent) setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const confirm = async (payout: DuePayout, courier: CourierRow) => {
    setBusy(payout.id); setMsg(null);
    try {
      const res = await apiPost<{ already_confirmed: boolean; manual_amount_cents?: number }>(
        `/admin/monetization/payouts/${payout.id}/confirm`, {});
      // Risca da lista na hora: sai da fila, entra no histórico e o
      // contador de restantes atualiza sem recarregar a tela. Ciclo
      // misto (parte Woovi) recarrega: ele só fecha com o saque também.
      const next = data && !(payout.woovi_amount_cents)
        ? applyConfirmedPayout(data, payout.id, new Date().toISOString()) : data;
      if (next) setData(next);
      const remaining = next ? remainingDue(next.couriers) : { couriers: 0, cents: 0 };
      setMsg({
        tone: 'green',
        text: (res.already_confirmed
          ? `Repasse de ${courier.name} já estava confirmado — nada foi debitado de novo.`
          : `Repasse manual de ${brl(res.manual_amount_cents ?? payout.amount_cents)} para ${courier.name} confirmado.`)
          + (remaining.couriers
            ? ` Restam ${remaining.couriers} motoboy(s), ${brl(remaining.cents)} a repassar.`
            : ' Fila zerada: ninguém esperando repasse. 🎉'),
      });
      setConfirming(null);
      void load(true);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const decideManual = async (r: ManualWithdrawRequest, approve: boolean) => {
    setBusy(r.id); setMsg(null);
    try {
      await apiPost(`/admin/monetization/manual-withdraw/${r.id}/${approve ? 'approve' : 'reject'}`, {});
      setMsg({ tone: 'green', text: approve
        ? `Saque de ${brl(r.amount_cents)} de ${r.courier_name} aprovado e baixado.`
        : `Saque de ${r.courier_name} recusado; o valor voltou ao saldo dele.` });
      void load(true);
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const saveWeekday = async () => {
    if (weekday == null || !data || weekday === data.close_weekday) return;
    setBusy('weekday'); setMsg(null);
    try {
      const view = await apiPut<PayoutsView>('/admin/monetization/payouts/config',
        { payout_close_weekday: weekday });
      setData(view);
      setMsg({
        tone: 'green',
        text: `Fechamento do repasse agora é ${WEEKDAYS[weekday].toLowerCase()} à meia-noite. `
          + 'Vale para os próximos ciclos; valores já congelados não mudam.',
      });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const copyPix = async (courier: CourierRow) => {
    if (!courier.pix_key) return;
    try {
      await navigator.clipboard.writeText(onlyDigits(courier.pix_key) || courier.pix_key);
      setCopied(courier.courier_id);
      setTimeout(() => setCopied(null), 2000);
    } catch { setMsg({ tone: 'red', text: 'Não consegui copiar — copie a chave manualmente.' }); }
  };

  if (loading) return <div className="space-y-3"><Skeleton className="h-32" /><Skeleton className="h-64" /></div>;
  if (error || !data) {
    return (
      <Card className="text-center">
        <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
        <p className="mt-2 font-bold">Não foi possível carregar os repasses</p>
        <p className="mt-1 text-sm text-brand-muted">{error}</p>
        <Button className="mt-4" onClick={() => load()}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
      </Card>
    );
  }

  const bigStat = (label: string, value: string, hint: string, dark = false) => (
    <div className={cn('rounded-3xl p-5 shadow-soft', dark ? 'bg-brand-black text-white' : 'bg-white')}>
      <p className={cn('text-xs font-bold uppercase tracking-wide', dark ? 'text-white/55' : 'text-brand-muted')}>{label}</p>
      <p className="mt-1 font-display text-3xl font-extrabold">{value}</p>
      <p className={cn('mt-1 text-xs', dark ? 'text-white/60' : 'text-brand-muted')}>{hint}</p>
    </div>
  );

  const queue = dueQueue(data.couriers, dueSearch);
  const accumulating = accumulatingOnly(data.couriers, dueSearch);
  const remaining = remainingDue(data.couriers);

  return (
    <div className="space-y-5">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <div className="grid gap-3 sm:grid-cols-3">
        {bigStat('A repassar agora', brl(data.totals.due_cents),
          data.totals.due_couriers
            ? `${data.totals.due_couriers} motoboy(s) com ciclo fechado esperando o Pix`
            : 'Nenhum ciclo fechado esperando pagamento', true)}
        {bigStat('Acumulando nesta semana', brl(data.totals.accumulating_cents),
          `Fecha ${data.close_weekday_label} à meia-noite (${new Date(data.next_close_at).toLocaleDateString('pt-BR')})`)}
        {bigStat('Total nas carteiras', brl(data.totals.wallet_cents),
          'Devido dos ciclos fechados + semana atual, somados')}
      </div>

      <Card className="p-5">
        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
              <CalendarClock className="h-5 w-5 text-brand-orange" /> Fechamento do ciclo
            </h3>
            <p className="mt-1 text-sm text-brand-muted">
              No dia escolhido, à meia-noite, o valor da semana congela como “a repassar”.
              Entregas depois disso contam para a semana seguinte. Você paga o Pix no app
              InfinitePay e confirma aqui — só o ciclo fechado zera.
            </p>
          </div>
          <Field label="Fecha toda" className="w-full sm:w-56">
            <Select value={weekday ?? data.close_weekday}
              onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEKDAYS.map((label, i) => <option key={label} value={i}>{label}</option>)}
            </Select>
          </Field>
          <Button loading={busy === 'weekday'} disabled={weekday === data.close_weekday}
            onClick={saveWeekday} className="min-h-11">
            Salvar dia
          </Button>
        </div>
      </Card>

      {(data.manual_withdraw_requests ?? []).some((r) => r.status === 'aguardando') && (
        <Card className="p-5">
          <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
            <Wallet className="h-5 w-5 text-brand-orange" /> Saques solicitados (Pix manual)
            <Badge tone="orange">
              {(data.manual_withdraw_requests ?? []).filter((r) => r.status === 'aguardando').length} aguardando
            </Badge>
          </h3>
          <p className="mt-1 text-sm text-brand-muted">
            Gateway InfinitePay: o motoboy solicitou, você manda o Pix líquido
            (bruto − R$ 1,00 da taxa do gateway, como na Woovi) e aprova aqui —
            aprovar significa que o Pix já foi enviado.
          </p>
          <ul className="mt-3 divide-y divide-black/5">
            {(data.manual_withdraw_requests ?? []).filter((r) => r.status === 'aguardando').map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{r.courier_name} · mandar Pix de {brl(r.net_cents)}</p>
                  <p className="text-sm text-brand-muted">
                    Bruto {brl(r.amount_cents)} − {brl(r.fee_cents)} taxa do gateway
                    = líquido {brl(r.net_cents)}
                  </p>
                  <p className="text-sm text-brand-muted">
                    Pix {r.pix_key_type === 'cpf' && r.pix_key ? maskCPF(r.pix_key) : r.pix_key ?? '—'}
                    {r.pix_holder_name ? ` · ${r.pix_holder_name}` : ''}
                    {r.requested_at ? ` · solicitado ${dateTime(r.requested_at)}` : ''}
                  </p>
                </div>
                {r.pix_key && (
                  <Button size="sm" variant="outline" onClick={() => {
                    void navigator.clipboard.writeText(onlyDigits(r.pix_key!) || r.pix_key!)
                      .then(() => setCopied(r.id)).catch(() => undefined);
                  }}>
                    <Copy className="h-4 w-4" /> {copied === r.id ? 'Copiado' : 'Copiar Pix'}
                  </Button>
                )}
                <Button size="sm" loading={busy === r.id} onClick={() => decideManual(r, true)}>
                  <Check className="h-4 w-4" /> Aprovar — Pix já enviado
                </Button>
                <Button size="sm" variant="outline" loading={busy === r.id}
                  onClick={() => decideManual(r, false)}>Recusar</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <WooviCard />

      <div className="flex flex-wrap items-center gap-3">
        <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
          <Bike className="h-5 w-5 text-brand-orange" /> A repassar
          <Badge tone={remaining.couriers ? 'orange' : 'green'}>
            {remaining.couriers
              ? `${remaining.couriers} restante(s) · ${brl(remaining.cents)}`
              : 'Fila zerada'}
          </Badge>
        </h3>
        <label className="relative ml-auto w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-muted" />
          <input value={dueSearch} onChange={(e) => setDueSearch(e.target.value)}
            placeholder="Pesquisar motoboy pelo nome"
            className="input h-11 bg-white pl-9" />
        </label>
      </div>
      <p className="-mt-3 text-sm text-brand-muted">
        Copie a chave, pague no app do banco e toque em <b>Pagamento feito</b>:
        o motoboy sai da lista e entra no histórico na hora. A GOLEVA não enxerga o Pix
        feito no seu banco, então esse toque é a confirmação — copiar sozinho não marca pago.
      </p>

      {queue.length === 0 ? (
        <Card className="p-5">
          <p className="flex items-center gap-2 font-display font-extrabold">
            <Bike className="h-5 w-5 text-brand-orange" />
            {dueSearch ? 'Nenhum motoboy a repassar com esse nome' : 'Ninguém esperando repasse'}
          </p>
          <p className="mt-1 text-sm text-brand-muted">
            {dueSearch
              ? 'Confira a busca ou veja no histórico abaixo se ele já recebeu.'
              : 'Quando o ciclo fechar, os motoboys aparecem aqui para você ir riscando a lista.'}
          </p>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {queue.map((c) => (
            <Card key={c.courier_id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-display text-lg font-extrabold">{c.name}</p>
                  <p className="truncate text-xs text-brand-muted">{c.email ?? ''}</p>
                </div>
                {c.due_cents > 0
                  ? <Badge tone="orange">A repassar {brl(c.due_cents)}</Badge>
                  : <Badge tone="gray">Sem ciclo fechado</Badge>}
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-2xl bg-brand-orangeSoft px-2 py-3">
                  <p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Devido</p>
                  <p className="truncate font-display font-extrabold text-brand-orange">{brl(c.due_cents)}</p>
                </div>
                <div className="rounded-2xl bg-brand-bg px-2 py-3">
                  <p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Nesta semana</p>
                  <p className="truncate font-display font-extrabold">{brl(c.accumulating_cents)}</p>
                  <p className="text-caption text-brand-muted">{c.accumulating_deliveries} entrega(s)</p>
                </div>
                <div className="rounded-2xl bg-brand-bg px-2 py-3">
                  <p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Total</p>
                  <p className="truncate font-display font-extrabold">{brl(c.total_cents)}</p>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
                <Landmark className="h-4 w-4 shrink-0 text-brand-orange" />
                {c.pix_key ? (
                  <>
                    <Badge tone="green">Pix ativo</Badge>
                    <span className="min-w-0">
                      Pix ({(c.pix_key_type ?? 'cpf').toUpperCase()}):{' '}
                      <b className="break-all">{pixLabel(c)}</b>
                      {c.pix_holder_name ? <span className="text-brand-muted"> · {c.pix_holder_name}</span> : null}
                    </span>
                    <button type="button" onClick={() => copyPix(c)}
                      className="inline-flex min-h-11 items-center gap-1 rounded-full bg-brand-bg px-3 text-xs font-bold">
                      {copied === c.courier_id
                        ? <><Check className="h-3.5 w-3.5 text-emerald-700" /> Copiado</>
                        : <><Copy className="h-3.5 w-3.5" /> Copiar chave</>}
                    </button>
                  </>
                ) : (
                  <span className="font-semibold text-red-600">
                    Sem chave Pix — ele ativa em Ganhos &gt; Pix para receber. Envie um aviso em Avisos.
                  </span>
                )}
                {c.pix_key
                  ? <Badge tone="green">Pix ativo</Badge>
                  : <Badge tone="red">Pix pendente</Badge>}
                {c.payout_terms_accepted_at
                  ? <Badge tone="green">Termos aceitos</Badge>
                  : <Badge tone="yellow">Termos pendentes</Badge>}
              </div>

              {c.due_payouts.map((p) => (
                <div key={p.id} className="mt-4 rounded-2xl border border-brand-orange/25 bg-brand-orangeSoft/50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-display font-extrabold">
                        {brl(p.amount_cents)}
                        <span className="ml-2 text-sm font-semibold text-brand-muted">
                          {p.deliveries_count} entrega(s)
                        </span>
                      </p>
                      <p className="text-xs text-brand-muted">
                        {cycleLabel(p.period_start, p.period_end)}
                        {p.method === 'asaas' ? ' · repasse automático antigo (Asaas)' : ''}
                        {p.method === 'woovi_subaccount'
                          ? ` · saque automático Woovi de ${brl(p.woovi_amount_cents ?? p.amount_cents)} (menos a taxa)`
                          : ''}
                        {p.method === 'misto'
                          ? ` · ${brl(p.woovi_amount_cents ?? 0)} pela Woovi + ${brl(p.manual_amount_cents ?? 0)} manual`
                          : ''}
                        {p.manual_confirmed_at
                          ? ` · parte manual já paga · aguardando saque Woovi de ${brl(p.woovi_amount_cents ?? 0)}`
                          : ''}
                      </p>
                    </div>
                    {p.manual_confirmed_at && (
                      <Badge tone="yellow">Aguardando saque Woovi</Badge>
                    )}
                    {(p.method === 'manual_pix' || p.method === 'misto') && !p.manual_confirmed_at && confirming !== p.id && (
                      <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                        <Button variant="outline" className="min-h-12 flex-1 text-base sm:flex-none"
                          disabled={!c.pix_key} onClick={() => copyPix(c)}>
                          {copied === c.courier_id
                            ? <><Check className="h-5 w-5 text-emerald-700" /> Chave copiada</>
                            : <><Copy className="h-5 w-5" /> Copiar chave Pix</>}
                        </Button>
                        <Button className="min-h-12 flex-1 text-base sm:flex-none"
                          disabled={!c.pix_key}
                          onClick={() => { setConfirming(p.id); setMsg(null); }}>
                          <Check className="h-5 w-5" /> Pagamento feito
                        </Button>
                      </div>
                    )}
                  </div>
                  {confirming === p.id && (
                    <div className="mt-3 rounded-2xl bg-white p-4">
                      <p className="text-sm">
                        Confirma que pagou <b>{brl(p.manual_amount_cents ?? p.amount_cents)}</b> para{' '}
                        <b>{c.name}</b> na chave <b className="break-all">{pixLabel(c)}</b>?
                        Ao confirmar, esse ciclo zera na carteira dele. Os{' '}
                        <b>{brl(c.accumulating_cents)}</b> da semana atual continuam contando.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button loading={busy === p.id} className="min-h-11"
                          onClick={() => confirm(p, c)}>
                          <Check className="h-5 w-5" /> Pagamento feito — riscar da lista
                        </Button>
                        <Button variant="outline" className="min-h-11"
                          onClick={() => setConfirming(null)}>
                          Ainda não paguei
                        </Button>
                      </div>
                    </div>
                  )}
                  {(p.woovi_amount_cents ?? 0) > 0 && (
                    <button type="button" disabled={busy === `fallback-${p.id}`}
                      className="mt-3 text-xs font-bold text-brand-orange underline"
                      onClick={async () => {
                        if (!window.confirm(
                          `Passar a parte Woovi (${brl(p.woovi_amount_cents ?? 0)}) de ${c.name} para a fila manual? `
                          + 'O valor volta da subconta e você paga o Pix manualmente.')) return;
                        setBusy(`fallback-${p.id}`); setMsg(null);
                        try {
                          await apiPost(`/admin/monetization/payouts/${p.id}/woovi-fallback`, {});
                          setMsg({ tone: 'green', text: `Parte Woovi de ${c.name} passou para a fila manual.` });
                          void load(true);
                        } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
                        setBusy(null);
                      }}>
                      Saque Woovi falhou? Passar para manual
                    </button>
                  )}
                </div>
              ))}
            </Card>
          ))}
        </div>
      )}

      {accumulating.length > 0 && (
        <Card className="p-5">
          <h3 className="font-display text-lg font-extrabold">Acumulando nesta semana</h3>
          <p className="mt-1 text-sm text-brand-muted">
            Ainda sem ciclo fechado — entram na fila quando a semana fechar.
          </p>
          <ul className="mt-2 divide-y divide-black/5">
            {accumulating.map((c) => (
              <li key={c.courier_id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                <span className="min-w-0 flex-1">
                  <b className="block truncate">{c.name}</b>
                  <span className="block text-xs text-brand-muted">
                    {c.accumulating_deliveries} entrega(s) nesta semana
                  </span>
                </span>
                {c.pix_key
                  ? <Badge tone="green">Pix ativo</Badge>
                  : <Badge tone="red">Pix pendente</Badge>}
                <span className="font-display font-extrabold">{brl(c.accumulating_cents)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
            <PiggyBank className="h-5 w-5 text-brand-orange" /> Histórico de repasses
          </h3>
          <label className="relative ml-auto w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-muted" />
            <input value={historySearch} onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Pesquisar quem já recebeu"
              className="input h-11 bg-white pl-9" />
          </label>
        </div>
        {filteredHistory.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-brand-muted">
            <Wallet className="h-4 w-4" />
            {historySearch
              ? 'Nenhum repasse encontrado para esse nome.'
              : 'Nenhum repasse feito ainda.'}
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-black/5">
            {historyPage.pageItems.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                <span className="min-w-0 flex-1">
                  <b className="block truncate">{h.courier_name}</b>
                  <span className="block text-xs text-brand-muted">
                    {cycleLabel(h.period_start, h.period_end)} · {h.deliveries_count} entrega(s)
                    {h.confirmed_at ? ` · pago em ${dateTime(h.confirmed_at)}` : ''}
                  </span>
                </span>
                <Badge tone={h.status === 'done' ? 'green' : 'red'}>
                  {h.status === 'done' ? 'Pago' : 'Falhou'}
                </Badge>
                <span className="font-display font-extrabold">{brl(h.amount_cents)}</span>
              </li>
            ))}
          </ul>
        )}
        <Pagination page={historyPage.page} totalPages={historyPage.totalPages} total={historyPage.total} onPage={historyPage.setPage} />
      </Card>
    </div>
  );
}
