import { useCallback, useEffect, useState } from 'react';
import { Landmark, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Input, Select } from '@/components/ui';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';

/**
 * Card Woovi em Repasses: provedor de recarga do lojista, modo de saque
 * do motoboy e política da taxa. A Woovi não tem repasse automático
 * nativo — quem chama o saque é a GOLEVA. Desligado por padrão: sem chave
 * no servidor, a tela mostra o estado honesto e nada é chamado.
 * Mensalidade do motoboy continua na InfinitePay.
 */

export interface WooviAdminView {
  enabled: boolean;
  key_configured: boolean;
  webhook_configured: boolean;
  recharge_provider: 'infinitepay' | 'woovi';
  withdraw_mode: 'weekly' | 'anytime' | 'both';
  withdraw_fee_policy: 'platform' | 'courier' | 'one_free_weekly';
  withdraw_fee_cents: number;
  withdraw_min_cents: number;
  counts: {
    eligible: number; ativa: number; pendente: number; erro: number;
    revisao: number; sem_subconta: number;
    creditos_pendentes: number; creditos_erro: number;
    creditos_pendentes_cents: number;
    saques_pendentes: number; saques_erro: number;
    saques_ciclo_cents: number; divida_cents: number;
  };
  actionable: number;
  subcontas_erro?: {
    courier_name: string; status: string;
    last_error: string | null; updated_at: string | null;
  }[];
  ultimo_erro_registro_saque?: {
    courier_name: string; erro: string; created_at: string | null;
  } | null;
  saques_recentes: {
    id: string; kind: string; courier_name: string; status: string;
    bruto_cents: number; taxa_cents: number | null; liquido_cents: number;
    created_at: string | null; paid_at: string | null; last_error: string | null;
  }[];
}

const MODE_LABEL: Record<WooviAdminView['withdraw_mode'], string> = {
  weekly: 'Fechamento semanal automático',
  anytime: 'Motoboy saca quando quiser',
  both: 'Os dois (semanal + botão Sacar)',
};
const FEE_LABEL: Record<WooviAdminView['withdraw_fee_policy'], string> = {
  courier: 'Desconta do motoboy em todo saque',
  platform: 'Plataforma paga a taxa',
  one_free_weekly: 'Um grátis por semana, extras descontam',
};
const SAQUE_STATUS: Record<string, { label: string; tone: 'green' | 'yellow' | 'red' | 'gray' }> = {
  pendente: { label: 'Pendente', tone: 'yellow' },
  processando: { label: 'Processando', tone: 'yellow' },
  pago: { label: 'Pago', tone: 'green' },
  erro: { label: 'Erro', tone: 'red' },
  manual: { label: 'Manual', tone: 'gray' },
};

export function WooviCard() {
  const [view, setView] = useState<WooviAdminView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [confirmingRetry, setConfirmingRetry] = useState(false);
  const [minReais, setMinReais] = useState('');

  const load = useCallback(async () => {
    try {
      const v = await apiGet<WooviAdminView>('/admin/monetization/woovi');
      setView(v);
      setMinReais((v.withdraw_min_cents / 100).toFixed(2).replace('.', ','));
    } catch { /* card some se a rota não responder; Repasses continua */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!view) return null;
  const c = view.counts;

  const save = async (patch: Record<string, unknown>, okText: string) => {
    setBusy('save'); setMsg(null);
    try {
      const v = await apiPut<WooviAdminView>('/admin/monetization/woovi', patch);
      setView(v);
      setMsg({ tone: 'green', text: okText });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const retry = async () => {
    setBusy('retry'); setMsg(null);
    try {
      const v = await apiPost<WooviAdminView & { ok: boolean }>(
        '/admin/monetization/woovi/process', {});
      setView(v);
      setConfirmingRetry(false);
      setMsg({ tone: 'green', text: 'Retry Woovi executado. Confira as contagens abaixo.' });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const stat = (label: string, value: string, hint?: string) => (
    <div className="rounded-2xl bg-brand-bg px-3 py-3 text-center">
      <p className="text-caption font-bold uppercase tracking-wide text-brand-muted">{label}</p>
      <p className="truncate font-display font-extrabold">{value}</p>
      {hint ? <p className="text-caption text-brand-muted">{hint}</p> : null}
    </div>
  );

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-2 font-display text-lg font-extrabold">
          <Landmark className="h-5 w-5 text-brand-orange" /> Subcontas Woovi
        </h3>
        {view.enabled
          ? <Badge tone="green">Integração ativa</Badge>
          : <Badge tone="gray">Integração desativada</Badge>}
        <Badge tone={view.key_configured ? 'green' : 'yellow'}>
          Chave no servidor: {view.key_configured ? 'sim' : 'não'}
        </Badge>
        <Badge tone={view.webhook_configured ? 'green' : 'yellow'}>
          Webhook: {view.webhook_configured ? 'configurado' : 'sem chave pública'}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-brand-muted">
        A Woovi recebe a recarga do lojista e, ao finalizar a corrida, a GOLEVA credita
        100% do frete na subconta do motoboy. A Woovi não repassa sozinha: o saque
        sai pela GOLEVA no fechamento semanal e/ou pelo botão Sacar dele, descontando{' '}
        {brl(view.withdraw_fee_cents)} de taxa por saque. A mensalidade continua na InfinitePay.
      </p>
      {!view.enabled && (
        <Alert tone="orange" >
          Integração desativada/sem chave no servidor: nenhuma chamada à Woovi acontece
          e o repasse manual continua igual.
        </Alert>
      )}
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Gateway selecionado (recarga + saque)">
          <Select value={view.recharge_provider}
            onChange={(e) => save({ recharge_provider: e.target.value },
              e.target.value === 'woovi'
                ? 'Gateway Woovi: recargas novas caem na Woovi e o saque do motoboy volta a ser automático. A mensalidade segue na InfinitePay.'
                : 'Gateway InfinitePay: recargas novas caem na InfinitePay (webhook credita sozinho) e o motoboy solicita o saque pra você aprovar após mandar o Pix.')}>
            <option value="infinitepay">InfinitePay — recarga automática, saque manual aprovado por você</option>
            <option value="woovi">Woovi — recarga e saque automáticos</option>
          </Select>
        </Field>
        <Field label="Saque do motoboy">
          <Select value={view.withdraw_mode}
            onChange={(e) => save({ withdraw_mode: e.target.value },
              `Modo de saque: ${MODE_LABEL[e.target.value as WooviAdminView['withdraw_mode']]}.`)}>
            {(Object.keys(MODE_LABEL) as WooviAdminView['withdraw_mode'][]).map((mode) => (
              <option key={mode} value={mode}>{MODE_LABEL[mode]}</option>
            ))}
          </Select>
        </Field>
        <Field label={`Taxa de saque (${brl(view.withdraw_fee_cents)})`}>
          <Select value={view.withdraw_fee_policy}
            onChange={(e) => save({ withdraw_fee_policy: e.target.value },
              `Taxa de saque: ${FEE_LABEL[e.target.value as WooviAdminView['withdraw_fee_policy']]}.`)}>
            {(Object.keys(FEE_LABEL) as WooviAdminView['withdraw_fee_policy'][]).map((policy) => (
              <option key={policy} value={policy}>{FEE_LABEL[policy]}</option>
            ))}
          </Select>
        </Field>
        <Field label="Saque mínimo (R$)">
          <div className="flex gap-2">
            <Input value={minReais} inputMode="decimal"
              onChange={(e) => setMinReais(e.target.value)} />
            <Button variant="outline" loading={busy === 'save'}
              onClick={() => {
                const cents = Math.round(Number(minReais.replace(',', '.')) * 100);
                if (Number.isFinite(cents) && cents >= 0) {
                  void save({ withdraw_min_cents: cents },
                    `Saque mínimo agora é ${brl(cents)}.`);
                }
              }}>
              Salvar
            </Button>
          </div>
        </Field>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stat('Subcontas ativas', `${c.ativa} de ${c.eligible}`,
          `${c.pendente} pendente(s) · ${c.erro} erro(s) · ${c.revisao} em revisão`)}
        {stat('Créditos pendentes', brl(c.creditos_pendentes_cents),
          `${c.creditos_pendentes} aguardando · ${c.creditos_erro} com erro`)}
        {stat('Saques do ciclo', brl(c.saques_ciclo_cents),
          `${c.saques_pendentes} pendente(s) · ${c.saques_erro} com erro`)}
        {stat('Dívida/conferência', brl(c.divida_cents),
          c.divida_cents > 0 ? 'Estorno após saque: conferir' : 'Nada pendente')}
      </div>

      {view.ultimo_erro_registro_saque && (
        <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4">
          <p className="font-display font-extrabold text-red-700">
            Falha ao registrar saque — motivo
          </p>
          <p className="mt-1 text-sm">
            <b>{view.ultimo_erro_registro_saque.courier_name}</b>
            <span className="text-brand-muted">
              {view.ultimo_erro_registro_saque.created_at
                ? ` · ${dateTime(view.ultimo_erro_registro_saque.created_at)}` : ''}
            </span>
            <span className="block text-red-700">
              {view.ultimo_erro_registro_saque.erro}
            </span>
          </p>
        </div>
      )}

      {(view.subcontas_erro?.length ?? 0) > 0 && (
        <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4">
          <p className="font-display font-extrabold text-red-700">
            Subconta com erro — motivo
          </p>
          <ul className="mt-1 divide-y divide-red-100">
            {view.subcontas_erro!.map((e, i) => (
              <li key={`${e.courier_name}-${i}`} className="py-2 text-sm">
                <b>{e.courier_name}</b>
                <span className="text-brand-muted">
                  {' '}· {e.status === 'revisao' ? 'em revisão' : 'erro'}
                  {e.updated_at ? ` · ${dateTime(e.updated_at)}` : ''}
                </span>
                <span className="block text-red-700">
                  {e.last_error ?? 'Sem detalhe do provedor.'}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-brand-muted">
            Erro não retenta sozinho: corrija a chave Pix do motoboy e
            use o botão de retry abaixo.
          </p>
        </div>
      )}

      <div className="mt-4">
        {!confirmingRetry ? (
          <Button variant="outline" disabled={view.actionable === 0}
            onClick={() => setConfirmingRetry(true)}>
            <RefreshCw className="h-4 w-4" />
            Criar/retry pendentes ({view.actionable})
          </Button>
        ) : (
          <div className="rounded-2xl bg-brand-bg p-4">
            <p className="text-sm">
              Tentar agora <b>{view.actionable}</b> item(ns) pendente(s) na Woovi
              (subcontas, créditos e saques)? Quem já está ativo/pago não é chamado de novo.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button loading={busy === 'retry'} onClick={retry}>Sim, tentar agora</Button>
              <Button variant="outline" onClick={() => setConfirmingRetry(false)}>Cancelar</Button>
            </div>
          </div>
        )}
      </div>

      {view.saques_recentes.length > 0 && (
        <div className="mt-4">
          <p className="font-display font-extrabold">Últimos saques (bruto · taxa · líquido)</p>
          <ul className="mt-1 divide-y divide-black/5">
            {view.saques_recentes.slice(0, 8).map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <b className="block truncate">{s.courier_name}</b>
                  <span className="block text-xs text-brand-muted">
                    {s.kind === 'weekly' ? 'Fechamento semanal' : 'Botão Sacar'}
                    {s.paid_at ? ` · pago em ${dateTime(s.paid_at)}` : ''}
                    {s.last_error ? ` · ${s.last_error}` : ''}
                  </span>
                </span>
                <Badge tone={SAQUE_STATUS[s.status]?.tone ?? 'gray'}>
                  {SAQUE_STATUS[s.status]?.label ?? s.status}
                </Badge>
                <span className="text-xs text-brand-muted">
                  {brl(s.bruto_cents)} − {brl(s.taxa_cents ?? 0)} ={' '}
                  <b className="text-sm text-inherit">{brl(s.liquido_cents)}</b>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
