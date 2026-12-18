import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Infinity as InfinityIcon, RefreshCw, TriangleAlert, Zap } from 'lucide-react';
import { Alert, Badge, Button, Card, Skeleton } from '@/components/ui';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import {
  isConfirmedStatus, METHOD_LABEL, PAYMENT_STATUS_LABEL,
  type AdminInfinitePay, type AdminInfinitePayTest,
} from '@/lib/monetization';
import { cn } from '@/lib/cn';
import { Pagination, usePagination } from '@/components/Pagination';

type ToggleKey = 'enabled' | 'recharges_enabled' | 'subscription_enabled';

const TOGGLES: { key: ToggleKey; label: string; hint: string }[] = [
  {
    key: 'enabled', label: 'Recebimentos InfinitePay (geral)',
    hint: 'Desligado: nenhum link novo de pagamento é gerado (recarga nem assinatura).',
  },
  {
    key: 'recharges_enabled', label: 'Recargas do lojista',
    hint: 'Lojista recarrega créditos pelo checkout InfinitePay (Pix sem taxa ou cartão).',
  },
  {
    key: 'subscription_enabled', label: 'Assinatura do entregador',
    hint: 'Mensalidade do motoboy cobrada pelo checkout InfinitePay, mês a mês pelo link.',
  },
];

function environmentLabel(env: string | null): string {
  if (!env) return '—';
  if (/prod/i.test(env)) return 'Produção';
  if (/sandbox|test/i.test(env)) return 'Testes (sandbox)';
  return env;
}

/**
 * Card InfinitePay em Configurações Financeiras: status real da conexão
 * (handle mascarado, ambiente, última confirmação — nunca a chave),
 * liga/desliga com efeito imediato no servidor, testar conexão e últimos
 * pagamentos (recargas + assinaturas). Handle/chave só mudam no servidor.
 */
export function InfinitePayCard() {
  const [data, setData] = useState<AdminInfinitePay | null>(null);
  const recentPage = usePagination(data?.recent ?? []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyToggle, setBusyToggle] = useState<ToggleKey | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AdminInfinitePayTest | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'orange'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setData(await apiGet<AdminInfinitePay>('/admin/monetization/infinitepay'));
    } catch (e) {
      setError(errorMessage(e));
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const toggle = async (key: ToggleKey, value: boolean) => {
    if (!data || busyToggle) return;
    const previous = data;
    setBusyToggle(key); setMsg(null);
    setData({ ...data, [key]: value }); // otimista; volta se o servidor recusar
    try {
      const saved = await apiPut<AdminInfinitePay>('/admin/monetization/infinitepay', { [key]: value });
      if (saved && typeof saved === 'object' && 'configured' in saved) setData(saved);
      const label = TOGGLES.find((t) => t.key === key)?.label ?? key;
      setMsg({
        tone: 'green',
        text: `${label} ${value ? 'ligado' : 'desligado'} — já valendo no servidor.`,
      });
    } catch (e) {
      setData(previous);
      setMsg({ tone: 'red', text: `Não foi possível salvar: ${errorMessage(e)}` });
    }
    setBusyToggle(null);
  };

  const [refunding, setRefunding] = useState<string | null>(null);
  const registerRefund = async (p: NonNullable<AdminInfinitePay['recent']>[number], type: 'refunded' | 'chargeback') => {
    const label = type === 'chargeback' ? 'chargeback' : 'estorno';
    if (!window.confirm(`Registrar ${label} feito no app InfinitePay? A GOLEVA retira os créditos/período deste pagamento uma única vez.`)) return;
    setRefunding(p.id); setMsg(null);
    try {
      await apiPost('/admin/monetization/infinitepay/refund', { kind: p.kind, id: p.id, type });
      setMsg({ tone: 'green', text: `${label === 'estorno' ? 'Estorno' : 'Chargeback'} registrado — créditos/período retirados.` });
      await load();
    } catch (e) {
      setMsg({ tone: 'red', text: `Não foi possível registrar: ${errorMessage(e)}` });
    }
    setRefunding(null);
  };

  const test = async () => {
    setTesting(true); setTestResult(null); setMsg(null);
    try {
      setTestResult(await apiPost<AdminInfinitePayTest>('/admin/monetization/infinitepay/test', {}));
    } catch (e) {
      setTestResult({ ok: false, configured: data?.configured ?? false, message: errorMessage(e) });
    }
    setTesting(false);
  };

  if (loading) return <Skeleton className="h-64" />;
  if (error || !data) {
    return (
      <Card className="text-center">
        <TriangleAlert className="mx-auto h-8 w-8 text-brand-orange" />
        <p className="mt-2 font-bold">Não foi possível carregar a InfinitePay</p>
        <p className="mt-1 text-sm text-brand-muted">{error}</p>
        <Button className="mt-4" onClick={load}><RefreshCw className="h-4 w-4" /> Tentar novamente</Button>
      </Card>
    );
  }

  const connected = data.configured && data.enabled;

  return (
    <Card className="overflow-hidden p-0">
      <div className="bg-brand-black p-5 text-white md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-go-gradient">
              <InfinityIcon className="h-6 w-6" />
            </span>
            <div>
              <h3 className="font-display text-lg font-extrabold leading-tight">InfinitePay — recebimento</h3>
              <p className="text-sm text-white/60">
                Checkout Integrado: Pix sem taxa ou cartão, confirmação automática por webhook.
              </p>
            </div>
          </div>
          <Badge tone={connected ? 'green' : data.configured ? 'yellow' : 'red'}>
            {!data.configured ? 'Não configurado' : data.enabled ? 'Ativo' : 'Desativado'}
          </Badge>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <dt className="text-xs text-white/55">Conta (handle)</dt>
            <dd className="mt-0.5 break-all font-bold">{data.handle_masked ?? '—'}</dd>
          </div>
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <dt className="text-xs text-white/55">Ambiente</dt>
            <dd className="mt-0.5 font-bold">{environmentLabel(data.environment)}</dd>
          </div>
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <dt className="text-xs text-white/55">Credencial no servidor</dt>
            <dd className="mt-0.5 font-bold">{data.configured ? 'Configurada' : 'Faltando'}</dd>
          </div>
          <div className="rounded-2xl bg-white/[0.06] p-3.5">
            <dt className="text-xs text-white/55">Última confirmação</dt>
            <dd className="mt-0.5 font-bold">
              {data.last_confirmed_at ? dateTime(data.last_confirmed_at) : 'Nenhuma ainda'}
            </dd>
          </div>
        </dl>
      </div>

      <div className="p-5 md:p-6">
        {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        {!data.configured && (
          <div className="mb-4">
            <Alert tone="orange" icon={<TriangleAlert className="h-5 w-5 shrink-0" />}>
              <b>Credencial não configurada no servidor.</b> Sem handle/chave no servidor,
              nenhum link de pagamento é gerado — os botões de pagar mostram esse aviso ao
              lojista e ao entregador, sem fingir cobrança.
            </Alert>
          </div>
        )}

        <div className="divide-y divide-black/5">
          {TOGGLES.map((t) => (
            <label key={t.key} className="flex cursor-pointer items-center gap-3 py-3.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{t.label}</span>
                <span className="block text-xs text-brand-muted">{t.hint}</span>
              </span>
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-orange"
                aria-label={t.label}
                checked={!!data[t.key]}
                disabled={busyToggle !== null}
                onChange={(e) => void toggle(t.key, e.target.checked)} />
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-brand-muted">
          Desligar impede links novos na hora. Links já gerados podem ainda ser pagos —
          o webhook confirma e credita normalmente, com registro.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button variant="dark" loading={testing} onClick={test}>
            <Zap className="h-5 w-5" /> Testar conexão
          </Button>
          <Button variant="outline" onClick={load}>
            <RefreshCw className="h-4 w-4" /> Atualizar status
          </Button>
        </div>
        {testResult && (
          <div className="mt-4">
            <Alert tone={testResult.ok ? 'green' : 'red'}
              icon={testResult.ok
                ? <BadgeCheck className="h-5 w-5 shrink-0" />
                : <TriangleAlert className="h-5 w-5 shrink-0" />}>
              <b>{testResult.ok ? 'Conexão OK.' : 'Conexão com problema.'}</b>{' '}
              {testResult.message}
              {!testResult.configured && ' (credencial não configurada no servidor)'}
            </Alert>
          </div>
        )}

        <div className="mt-5 grid gap-3 text-sm md:grid-cols-2">
          <Alert tone="orange">
            <b>Cartão sempre aparece no checkout.</b> A InfinitePay não permite desativar o
            cartão no link de pagamento — “só Pix” não é garantível. O Pix é sem taxa; se o
            pagador escolher cartão, valem as taxas do cartão da InfinitePay.
          </Alert>
          <Alert tone="gray">
            <b>Handle e chave só mudam no servidor</b> (variáveis de ambiente da API), por
            segurança. A chave nunca é exibida nesta tela nem enviada ao navegador.
          </Alert>
        </div>

        <h4 className="mb-2 mt-6 font-display text-base font-extrabold">Pagamentos recentes</h4>
        {data.recent?.length ? (
          <div className="divide-y divide-black/5 rounded-3xl border border-black/5 p-2">
            {recentPage.pageItems.map((p) => (
              <div key={`${p.kind}-${p.id}`} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">
                    {p.kind === 'recharge' ? 'Recarga do lojista' : 'Assinatura do entregador'}
                    {p.payer_name ? ` · ${p.payer_name}` : ''}
                  </p>
                  <p className="text-xs text-brand-muted">
                    {dateTime(p.paid_at ?? p.created_at)}
                    {p.capture_method && ` · ${METHOD_LABEL[p.capture_method] ?? p.capture_method}`}
                    {p.kind === 'recharge' && p.credits_cents != null && ` · saldo +${brl(p.credits_cents)}`}
                  </p>
                </div>
                <Badge tone={isConfirmedStatus(p.status) ? 'green' : p.status === 'pending' ? 'yellow' : 'gray'}>
                  {PAYMENT_STATUS_LABEL[p.status] ?? p.status}
                </Badge>
                <p className={cn('font-display font-bold', isConfirmedStatus(p.status) && 'text-emerald-700')}>
                  {brl(p.paid_amount_cents ?? p.amount_cents)}
                </p>
                {isConfirmedStatus(p.status) && (
                  <span className="flex gap-1">
                    <Button variant="outline" size="sm" loading={refunding === p.id}
                      onClick={() => void registerRefund(p, 'refunded')}>Registrar estorno</Button>
                    <Button variant="outline" size="sm" loading={refunding === p.id}
                      onClick={() => void registerRefund(p, 'chargeback')}>Chargeback</Button>
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-3xl border border-dashed border-black/10 p-4 text-sm text-brand-muted">
            Nenhum pagamento InfinitePay ainda. Recargas e assinaturas pagas aparecem aqui com
            status e forma de pagamento.
          </p>
        )}
        <Pagination page={recentPage.page} totalPages={recentPage.totalPages} total={recentPage.total} onPage={recentPage.setPage} />
      </div>
    </Card>
  );
}
