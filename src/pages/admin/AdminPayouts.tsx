import { useCallback, useEffect, useState } from 'react';
import {
  Bike, CalendarClock, Check, Copy, Landmark, PiggyBank, RefreshCw, TriangleAlert, Wallet,
} from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Select, Skeleton } from '@/components/ui';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, maskCPF, onlyDigits } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Pagination, usePagination } from '@/components/Pagination';

/**
 * Repasses semanais (etapa B): o ciclo fecha no dia configurado e congela
 * o devido de cada motoboy; entregas depois do fechamento acumulam no
 * ciclo novo. O Admin paga o Pix manualmente no app InfinitePay e
 * confirma aqui — só então o devido zera, sem tocar no ciclo atual.
 */

interface DuePayout {
  id: string; amount_cents: number; deliveries_count: number; status: string;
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
interface PayoutsView {
  close_weekday: number; close_weekday_label: string;
  cycle_start_at: string; next_close_at: string;
  totals: { due_cents: number; due_couriers: number; accumulating_cents: number; wallet_cents: number };
  couriers: CourierRow[];
  history: (DuePayout & { courier_id: string; courier_name: string })[];
}

const WEEKDAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const dayBR = (isoDate: string) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
const pixLabel = (c: CourierRow) => {
  if (!c.pix_key) return null;
  return c.pix_key_type === 'cpf' && onlyDigits(c.pix_key).length === 11
    ? maskCPF(c.pix_key) : c.pix_key;
};

export function PayoutsTab() {
  const [data, setData] = useState<PayoutsView | null>(null);
  const historyPage = usePagination(data?.history ?? []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [weekday, setWeekday] = useState<number | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const view = await apiGet<PayoutsView>('/admin/monetization/payouts');
      setData(view);
      setWeekday(view.close_weekday);
    } catch (e) { setError(errorMessage(e)); }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const confirm = async (payout: DuePayout, courier: CourierRow) => {
    setBusy(payout.id); setMsg(null);
    try {
      const res = await apiPost<{ already_confirmed: boolean }>(
        `/admin/monetization/payouts/${payout.id}/confirm`, {});
      setMsg({
        tone: 'green',
        text: res.already_confirmed
          ? `Repasse de ${courier.name} já estava confirmado — nada foi debitado de novo.`
          : `Repasse de ${brl(payout.amount_cents)} para ${courier.name} confirmado. `
            + 'O ciclo fechado zerou e o que ele já ganhou na semana atual continua na carteira.',
      });
      setConfirming(null);
      await load();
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
        <Button className="mt-4" onClick={load}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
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

      {data.couriers.length === 0 ? (
        <Card className="p-5">
          <p className="flex items-center gap-2 font-display font-extrabold">
            <Bike className="h-5 w-5 text-brand-orange" /> Nenhum motoboy com saldo
          </p>
          <p className="mt-1 text-sm text-brand-muted">
            Quando um motoboy concluir entregas, ele aparece aqui com o valor devido e o acumulando.
          </p>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {data.couriers.map((c) => (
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
                <div className="rounded-2xl bg-orange-50 px-2 py-3">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-brand-muted">Devido</p>
                  <p className="truncate font-display font-extrabold text-brand-orange">{brl(c.due_cents)}</p>
                </div>
                <div className="rounded-2xl bg-brand-bg px-2 py-3">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-brand-muted">Nesta semana</p>
                  <p className="truncate font-display font-extrabold">{brl(c.accumulating_cents)}</p>
                  <p className="text-[11px] text-brand-muted">{c.accumulating_deliveries} entrega(s)</p>
                </div>
                <div className="rounded-2xl bg-brand-bg px-2 py-3">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-brand-muted">Total</p>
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
                        ? <><Check className="h-3.5 w-3.5 text-emerald-600" /> Copiado</>
                        : <><Copy className="h-3.5 w-3.5" /> Copiar chave</>}
                    </button>
                  </>
                ) : (
                  <>
                    <Badge tone="red">Pix pendente</Badge>
                    <span className="font-semibold text-red-600">
                      Sem chave Pix — ele ativa em Ganhos &gt; Pix para receber. Envie um aviso em Avisos.
                    </span>
                  </>
                )}
                {c.payout_terms_accepted_at
                  ? <Badge tone="green">Termos aceitos</Badge>
                  : <Badge tone="yellow">Termos pendentes</Badge>}
              </div>

              {c.due_payouts.map((p) => (
                <div key={p.id} className="mt-4 rounded-2xl border border-brand-orange/25 bg-orange-50/50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-display font-extrabold">
                        {brl(p.amount_cents)}
                        <span className="ml-2 text-sm font-semibold text-brand-muted">
                          {p.deliveries_count} entrega(s)
                        </span>
                      </p>
                      <p className="text-xs text-brand-muted">
                        Ciclo {dayBR(p.period_start)} a {dayBR(p.period_end)}
                        {p.method !== 'manual_pix' ? ' · repasse automático antigo (Asaas)' : ''}
                      </p>
                    </div>
                    {p.method === 'manual_pix' && confirming !== p.id && (
                      <Button size="sm" className="min-h-11" disabled={!c.pix_key}
                        onClick={() => { setConfirming(p.id); setMsg(null); }}>
                        Confirmar repasse feito
                      </Button>
                    )}
                  </div>
                  {confirming === p.id && (
                    <div className="mt-3 rounded-2xl bg-white p-4">
                      <p className="text-sm">
                        Você já pagou o Pix de <b>{brl(p.amount_cents)}</b> para{' '}
                        <b>{c.name}</b> na chave <b className="break-all">{pixLabel(c)}</b>?
                        Ao confirmar, esse ciclo zera na carteira dele. Os{' '}
                        <b>{brl(c.accumulating_cents)}</b> da semana atual continuam contando.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button loading={busy === p.id} className="min-h-11"
                          onClick={() => confirm(p, c)}>
                          <Check className="h-4 w-4" /> Sim, Pix pago — confirmar
                        </Button>
                        <Button variant="outline" className="min-h-11"
                          onClick={() => setConfirming(null)}>
                          Ainda não paguei
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </Card>
          ))}
        </div>
      )}

      <Card className="p-5">
        <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
          <PiggyBank className="h-5 w-5 text-brand-orange" /> Histórico de repasses
        </h3>
        {data.history.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-brand-muted">
            <Wallet className="h-4 w-4" /> Nenhum repasse feito ainda.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-black/5">
            {historyPage.pageItems.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                <span className="min-w-0 flex-1">
                  <b className="block truncate">{h.courier_name}</b>
                  <span className="block text-xs text-brand-muted">
                    Ciclo {dayBR(h.period_start)} a {dayBR(h.period_end)} · {h.deliveries_count} entrega(s)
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
