import { useCallback, useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, KeyRound, Wallet, XCircle } from 'lucide-react';
import { AdminPage } from './AdminLayout';
import { Alert, Badge, Button, Card, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { EmptyState } from '@/components/brand';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime, maskCPF, onlyDigits } from '@/lib/format';
import { useAdmin } from '@/hooks/useAdmin';

type WithdrawRequest = {
  id: string; courier_id: string; courier_name: string;
  amount_cents: number; fee_cents: number; net_cents: number; status: string;
  requested_at: string | null; decided_at: string | null;
  decision_note: string | null;
  pix_key: string | null; pix_key_type: string | null;
  pix_holder_name: string | null;
};

type PixRequest = {
  id: string; courier_id: string; full_name: string; phone: string | null;
  is_test_account: boolean; message: string; status: string;
  current_key: string | null; requested_key: string | null;
  requested_holder: string | null; resolution_note: string | null;
  woovi_subaccount_status: string | null;
  created_at: string; resolved_at: string | null;
};

const STATUS: Record<string, { label: string; tone: 'yellow' | 'green' | 'red' }> = {
  pending: { label: 'Aguardando análise', tone: 'yellow' },
  resolved: { label: 'Aprovada', tone: 'green' },
  rejected: { label: 'Rejeitada', tone: 'red' },
};

export default function AdminPixRequests() {
  const { info } = useAdmin();
  const [rows, setRows] = useState<PixRequest[] | null>(null);
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [withdraws, setWithdraws] = useState<WithdrawRequest[] | null>(null);
  const [withdrawMsg, setWithdrawMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState('');

  const load = useCallback(() => {
    apiGet<{ requests: PixRequest[] }>(`/admin/pix-requests?status=${filter}`)
      .then((r) => setRows(r.requests ?? []))
      .catch((e) => { setRows([]); setError(errorMessage(e)); });
  }, [filter]);
  useEffect(load, [load]);

  // Saques solicitados (Pix manual): a fila que o dono procura aqui.
  // Antes só existia em Configurações Financeiras › Repasses.
  const loadWithdraws = useCallback(() => {
    if (!info?.is_superadmin) { setWithdraws([]); return; }
    apiGet<{ requests: WithdrawRequest[] }>('/admin/manual-withdraw-requests')
      .then((r) => setWithdraws(r.requests ?? []))
      .catch(() => setWithdraws([]));
  }, [info?.is_superadmin]);
  useEffect(loadWithdraws, [loadWithdraws]);

  const decideWithdraw = async (r: WithdrawRequest, approve: boolean) => {
    setBusyId(r.id); setWithdrawMsg(null);
    try {
      await apiPost(`/admin/monetization/manual-withdraw/${r.id}/${approve ? 'approve' : 'reject'}`, {});
      setWithdrawMsg({ tone: 'green', text: approve
        ? `Saque de ${brl(r.net_cents)} de ${r.courier_name} aprovado e baixado.`
        : `Saque de ${r.courier_name} recusado; o valor voltou à carteira dele.` });
      loadWithdraws();
    } catch (e) { setWithdrawMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusyId('');
  };

  const decide = async (r: PixRequest, action: 'approve' | 'reject') => {
    setBusyId(r.id); setError('');
    try {
      await apiPost(`/admin/pix-requests/${r.id}/decision`, {
        action,
        note: notes[r.id]?.trim() || undefined,
        key: action === 'approve' && !r.requested_key ? keys[r.id]?.trim() : undefined,
      });
      load();
    } catch (e) { setError(errorMessage(e)); } finally { setBusyId(''); }
  };

  return (
    <AdminPage title="Solicitações Pix"
      subtitle="Saques solicitados pelos motoboys e alterações de chave Pix.">
      {info?.is_superadmin && (
        <Card className="mb-5 p-5">
          <h3 className="flex flex-wrap items-center gap-2 font-display text-lg font-extrabold">
            <Wallet className="h-5 w-5 text-brand-orange" /> Saques solicitados
            <Badge tone={(withdraws ?? []).some((r) => r.status === 'aguardando') ? 'orange' : 'green'}>
              {(withdraws ?? []).filter((r) => r.status === 'aguardando').length} aguardando
            </Badge>
          </h3>
          <p className="mt-1 text-sm text-brand-muted">
            O motoboy solicitou e a carteira dele já zerou. Mande o Pix líquido
            (bruto − R$ 1,00 da taxa do gateway) em até 3 horas e aprove aqui —
            aprovar significa que o Pix já foi enviado. Recusar devolve o valor
            à carteira dele.
          </p>
          {withdrawMsg && <div className="mt-3"><Alert tone={withdrawMsg.tone}>{withdrawMsg.text}</Alert></div>}
          {withdraws === null ? (
            <div className="mt-3"><Skeleton className="h-24" /></div>
          ) : (withdraws ?? []).filter((r) => r.status === 'aguardando').length === 0 ? (
            <p className="mt-3 text-sm text-brand-muted">
              Nenhum saque aguardando. Quando um motoboy solicitar, ele aparece
              aqui na hora e você é avisado.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-black/5">
              {(withdraws ?? []).filter((r) => r.status === 'aguardando').map((r) => (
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
                        .then(() => setCopiedId(r.id)).catch(() => undefined);
                    }}>
                      <Copy className="h-4 w-4" /> {copiedId === r.id ? 'Copiado' : 'Copiar Pix'}
                    </Button>
                  )}
                  <Button size="sm" loading={busyId === r.id} onClick={() => decideWithdraw(r, true)}>
                    <Check className="h-4 w-4" /> Aprovar — Pix já enviado
                  </Button>
                  <Button size="sm" variant="outline" loading={busyId === r.id}
                    onClick={() => decideWithdraw(r, false)}>Recusar</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-extrabold">
        <KeyRound className="h-5 w-5 text-brand-orange" /> Alterações de chave Pix
      </h3>
      <div className="mb-4 flex gap-2">
        <Button variant={filter === 'pending' ? 'primary' : 'outline'} onClick={() => setFilter('pending')}>
          Aguardando
        </Button>
        <Button variant={filter === 'all' ? 'primary' : 'outline'} onClick={() => setFilter('all')}>
          Todas
        </Button>
      </div>
      {error && <Alert tone="red">{error}</Alert>}
      {rows === null ? (
        <div className="space-y-3"><Skeleton className="h-36" /><Skeleton className="h-36" /></div>
      ) : rows.length === 0 ? (
        <EmptyState title="Nenhuma solicitação"
          text={filter === 'pending'
            ? 'Quando um motoboy pedir alteração da chave Pix, ela aparece aqui e você é avisado na hora.'
            : 'Nenhuma solicitação de alteração de Pix registrada.'} />
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <Card key={r.id} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <KeyRound className="h-5 w-5 text-brand-orange" />
                <p className="font-display text-lg font-extrabold">{r.full_name}</p>
                {r.is_test_account && <Badge tone="yellow">Conta de teste</Badge>}
                <Badge tone={STATUS[r.status]?.tone ?? 'yellow'}>
                  {STATUS[r.status]?.label ?? r.status}
                </Badge>
                <span className="ml-auto text-sm text-brand-muted">{dateTime(r.created_at)}</span>
              </div>
              <div className="grid gap-2 text-sm sm:grid-cols-2">
                <p><span className="text-brand-muted">Chave atual:</span>{' '}
                  <strong>{r.current_key ? `CPF ${r.current_key}` : 'sem chave'}</strong></p>
                <p><span className="text-brand-muted">Chave nova pedida:</span>{' '}
                  <strong>{r.requested_key ? `CPF ${r.requested_key}` : 'não informada na solicitação'}</strong></p>
                {r.requested_holder && (
                  <p><span className="text-brand-muted">Titular informado:</span> {r.requested_holder}</p>
                )}
                {r.phone && <p><span className="text-brand-muted">WhatsApp:</span> {r.phone}</p>}
              </div>
              <p className="rounded-2xl bg-brand-bg p-3 text-sm">“{r.message}”</p>
              {r.status !== 'pending' && (
                <p className="text-sm text-brand-muted">
                  Decidida em {dateTime(r.resolved_at)}
                  {r.resolution_note ? ` · ${r.resolution_note}` : ''}
                </p>
              )}
              {r.status === 'pending' && (info?.is_superadmin ? (
                <div className="space-y-3">
                  {!r.requested_key && (
                    <Field label="Nova chave Pix (CPF) — solicitação antiga, sem chave informada">
                      <Input value={keys[r.id] ?? ''} inputMode="numeric"
                        onChange={(e) => setKeys({ ...keys, [r.id]: e.target.value })}
                        placeholder="CPF do motoboy" />
                    </Field>
                  )}
                  <Field label="Observação (vai pro motoboy, principalmente se rejeitar)">
                    <Textarea value={notes[r.id] ?? ''} maxLength={300}
                      onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Button variant="danger" loading={busyId === r.id}
                      onClick={() => decide(r, 'reject')}>
                      <XCircle className="h-4 w-4" />Rejeitar
                    </Button>
                    <Button loading={busyId === r.id} onClick={() => decide(r, 'approve')}>
                      <CheckCircle2 className="h-4 w-4" />Aprovar e trocar
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-brand-muted">
                  Somente o Super Admin aprova ou rejeita a alteração de Pix.
                </p>
              ))}
            </Card>
          ))}
        </div>
      )}
    </AdminPage>
  );
}
