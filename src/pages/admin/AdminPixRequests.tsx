import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, XCircle } from 'lucide-react';
import { AdminPage } from './AdminLayout';
import { Alert, Badge, Button, Card, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { EmptyState } from '@/components/brand';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { dateTime } from '@/lib/format';
import { useAdmin } from '@/hooks/useAdmin';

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

  const load = useCallback(() => {
    apiGet<{ requests: PixRequest[] }>(`/admin/pix-requests?status=${filter}`)
      .then((r) => setRows(r.requests ?? []))
      .catch((e) => { setRows([]); setError(errorMessage(e)); });
  }, [filter]);
  useEffect(load, [load]);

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
      subtitle="Alterações de chave Pix pedidas pelos motoboys. Chaves sempre mascaradas aqui.">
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
