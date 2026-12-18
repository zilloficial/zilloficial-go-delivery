import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileSpreadsheet, X } from 'lucide-react';
import { Alert, Badge, Button, Chips, Field, Input, Sheet, Skeleton, Stat, Textarea } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSignedUrl } from '@/lib/storage';
import { downloadCSV } from '@/lib/export';
import { ACTIVE_STATUSES, brl, CATEGORY_LABEL, dateTime, km, maskPhone, STATUS_LABEL } from '@/lib/format';
import { AdminPage } from './AdminLayout';
import { Pagination, usePagination } from '@/components/Pagination';

// ======================= ENTREGAS
interface DRow {
  id: string; code: string; status: string; created_at: string; delivered_at: string | null; pickup_name: string; recipient_name: string; recipient_phone: string;
  dropoff_address: string; dropoff_number: string; dropoff_district: string; package_category: string; distance_m: number; price_total_cents: number;
  platform_fee_cents: number; courier_payout_cents: number; payment_method: string; proof_method: string; cancel_reason: string | null;
  courier_id: string | null; courier_name: string | null;
}
const tone = (s: string) => (s === 'delivered' || s === 'returned' ? 'green' : s === 'cancelled' || s === 'payment_failed' ? 'red' : s === 'no_courier' ? 'yellow' : 'orange');

function DeliverySheet({ d, onClose, onDone }: { d: DRow | null; onClose: () => void; onDone: () => void }) {
  const [hist, setHist] = useState<{ id: number; event: string; created_at: string; reason: string | null; actor_role: string }[]>([]);
  const [proof, setProof] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const proofUrl = useSignedUrl('delivery-proofs', proof);
  useEffect(() => {
    if (!d) return;
    setReason(''); setMsg(null);
    apiGet<{ history: typeof hist; proof: { storage_path: string | null } | null }>(`/admin/deliveries/${d.id}`)
      .then((r) => { setHist(r.history ?? []); setProof(r.proof?.storage_path ?? null); }).catch(() => undefined);
  }, [d]);
  if (!d) return null;
  const cancel = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ refund: string }>(`/admin/deliveries/${d.id}/cancel`, { reason });
      setMsg({ tone: 'green', text: r.refund === 'none' ? 'Entrega cancelada.' : 'Entrega cancelada e estorno solicitado.' }); onDone();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };
  const EVENT: Record<string, string> = { created: 'Criada', searching: 'Procurando entregador', courier_assigned: 'Entregador encontrado', to_pickup: 'A caminho da coleta', to_dropoff: 'A caminho do destino', payment_confirmed: 'Pagamento confirmado', incident: 'Ocorrência', courier_released: 'Entregador desistiu', search_restarted: 'Nova busca', search_retry: 'Nova busca' };
  return (
    <Sheet open={!!d} onClose={onClose} title={`Entrega ${d.code}`} full>
      <Badge tone={tone(d.status)}>{STATUS_LABEL[d.status]}</Badge>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <Stat label="Lojista paga" value={brl(d.price_total_cents)} />
        <Stat label="Motoboy recebe" value={brl(d.courier_payout_cents)} />
        <Stat label="Taxa GOLEVA (antiga)" value={brl(d.platform_fee_cents)} />
      </div>
      <div className="mt-4 space-y-1.5 text-sm">
        <p><span className="text-brand-muted">Coleta:</span> {d.pickup_name}</p>
        <p><span className="text-brand-muted">Destino:</span> {d.recipient_name} · {maskPhone(d.recipient_phone)} · {d.dropoff_address}, {d.dropoff_number} - {d.dropoff_district}</p>
        <p><span className="text-brand-muted">Entregador:</span> {d.courier_name ?? '—'}</p>
        <p><span className="text-brand-muted">Encomenda:</span> {CATEGORY_LABEL[d.package_category]} · {km(d.distance_m)} · {d.payment_method === 'pix' ? 'Pix' : d.payment_method === 'app_credits' ? 'Créditos do app' : 'Cartão'}</p>
        {d.cancel_reason && <p className="text-red-600">{d.cancel_reason}</p>}
      </div>
      <h3 className="mb-2 mt-5 font-bold">Linha do tempo</h3>
      <ol className="space-y-2 border-l-2 border-black/5 pl-4 text-sm">
        {hist.map((h) => <li key={h.id}><b>{STATUS_LABEL[h.event] ?? EVENT[h.event] ?? h.event}</b> <span className="text-xs text-brand-muted">· {dateTime(h.created_at)} · {h.actor_role}</span>{h.reason && <p className="text-xs text-brand-muted">{h.reason}</p>}</li>)}
      </ol>
      {proofUrl && <img src={proofUrl} alt="Comprovante" className="mt-4 w-full rounded-2xl" />}
      {!['delivered', 'returned', 'cancelled'].includes(d.status) && (
        <div className="mt-6 space-y-3 rounded-2xl bg-red-50/60 p-4">
          <Field label="Cancelar pela equipe (motivo)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
          <Button variant="danger" block loading={busy} disabled={reason.trim().length < 3} onClick={cancel}><X className="h-4 w-4" />Cancelar entrega e estornar se pago</Button>
        </div>
      )}
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </Sheet>
  );
}

export function AdminDeliveries() {
  const [rows, setRows] = useState<DRow[] | null>(null);
  const [filter, setFilter] = useState<'active' | 'done' | 'cancelled' | 'all'>('active');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<DRow | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = useCallback(() => {
    apiGet<{ deliveries: DRow[] }>('/admin/deliveries')
      .then((r) => { setRows(r.deliveries ?? []); setLoadErr(null); })
      .catch((e) => { setRows((cur) => cur ?? []); setLoadErr(errorMessage(e)); });
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);
  const list = useMemo(() => (rows ?? []).filter((d) => {
    if (filter === 'active' && !ACTIVE_STATUSES.includes(d.status)) return false;
    if (filter === 'done' && !['delivered', 'returned'].includes(d.status)) return false;
    if (filter === 'cancelled' && !['cancelled', 'payment_failed'].includes(d.status)) return false;
    return !q || [d.code, d.pickup_name, d.recipient_name, d.dropoff_district].some((x) => x.toLowerCase().includes(q.toLowerCase()));
  }), [rows, filter, q]);
  const listPage = usePagination(list, [filter, q]);
  return (
    <AdminPage title="Entregas" subtitle="Atualiza a cada 15 segundos · últimas 500"
      actions={<Button variant="outline" size="sm" disabled={!list.length} onClick={() => downloadCSV('entregas.csv',
        ['Código', 'Data', 'Status', 'Lojista', 'Destinatário', 'Bairro', 'Total', 'Motoboy', 'GOLEVA'],
        list.map((d) => [d.code, dateTime(d.created_at), STATUS_LABEL[d.status], d.pickup_name, d.recipient_name, d.dropoff_district,
          (d.price_total_cents / 100).toFixed(2).replace('.', ','), (d.courier_payout_cents / 100).toFixed(2).replace('.', ','),
          (d.platform_fee_cents / 100).toFixed(2).replace('.', ',')]))}><FileSpreadsheet className="h-4 w-4" />CSV</Button>}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <Input placeholder="Buscar por código, lojista, cliente ou bairro" value={q} onChange={(e) => setQ(e.target.value)} className="md:max-w-sm" />
        <Chips value={filter} onChange={setFilter} options={[{ value: 'active', label: 'Em andamento' }, { value: 'done', label: 'Concluídas' }, { value: 'cancelled', label: 'Canceladas' }, { value: 'all', label: 'Todas' }]} />
      </div>
      {loadErr && (
        <div className="mt-4"><Alert>{loadErr}</Alert>
          <Button variant="outline" size="sm" className="mt-2" onClick={load}>Tentar de novo</Button></div>
      )}
      <div className="card mt-4 overflow-x-auto p-0">
        {!rows ? <Skeleton className="h-40" /> : list.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">{loadErr ? 'Não foi possível carregar as entregas.' : 'Nenhuma entrega neste filtro. Troque o filtro acima para ver outras.'}</p> : (
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-brand-bg text-left text-xs text-brand-muted"><tr><th className="p-3">Código</th><th>Data</th><th>Lojista</th><th>Destino</th><th>Entregador</th><th>Status</th><th className="pr-3 text-right">Total</th></tr></thead>
            <tbody className="divide-y divide-black/5">
              {listPage.pageItems.map((d) => (
                <tr key={d.id} onClick={() => setSel(d)} className="cursor-pointer hover:bg-brand-bg">
                  <td className="p-3 font-mono text-xs">{d.code}</td><td>{dateTime(d.created_at)}</td><td>{d.pickup_name}</td><td>{d.dropoff_district}</td>
                  <td>{d.courier_name ?? '—'}</td><td><Badge tone={tone(d.status)}>{STATUS_LABEL[d.status]}</Badge></td>
                  <td className="pr-3 text-right font-semibold">{brl(d.price_total_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows && <Pagination page={listPage.page} totalPages={listPage.totalPages} total={listPage.total} onPage={listPage.setPage} className="px-3 pb-3" />}
      </div>
      <DeliverySheet d={sel} onClose={() => setSel(null)} onDone={load} />
    </AdminPage>
  );
}

// ======================= FINANCEIRO
interface Pay { id: string; created_at: string; status: string; method: string; amount_cents: number; environment: string; delivery_code: string; pickup_name: string }
interface Ref { id: string; created_at: string; status: string; amount_cents: number; reason: string; error: string | null }
interface Pout { id: string; created_at: string; status: string; amount_cents: number; period_start: string; period_end: string; error: string | null; courier_name: string }

export function AdminFinance() {
  const [tab, setTab] = useState<'payments' | 'refunds' | 'payouts'>('payments');
  const [pays, setPays] = useState<Pay[] | null>(null);
  const [refs, setRefs] = useState<Ref[]>([]);
  const [pouts, setPouts] = useState<Pout[]>([]);
  const [comm, setComm] = useState(0);
  const [pending, setPending] = useState({ available: 0, pending: 0 });
  const [received, setReceived] = useState(0);
  useEffect(() => {
    apiGet<{ payments: Pay[]; refunds: Ref[]; payouts: Pout[]; totals: { commission_month: number; received_month: number; wallets_available: number; wallets_pending: number } }>('/admin/finance')
      .then((r) => {
        setPays(r.payments ?? []); setRefs(r.refunds ?? []); setPouts(r.payouts ?? []);
        setComm(r.totals?.commission_month ?? 0); setReceived(r.totals?.received_month ?? 0);
        setPending({ available: r.totals?.wallets_available ?? 0, pending: r.totals?.wallets_pending ?? 0 });
      }).catch(() => setPays([]));
  }, []);
  const confirmedMonth = received;
  const paysPage = usePagination(pays ?? [], [tab]);
  const refsPage = usePagination(refs, [tab]);
  const poutsPage = usePagination(pouts, [tab]);
  const st: Record<string, 'green' | 'yellow' | 'red' | 'gray'> = { confirmed: 'green', done: 'green', pending: 'yellow', requested: 'yellow', processing: 'yellow', refund_requested: 'yellow', scheduled: 'yellow', failed: 'red', refunded: 'gray', cancelled: 'gray' };
  return (
    <AdminPage title="Financeiro">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Recebido no mês" value={brl(confirmedMonth)} />
        <Stat label="Mensalidades GOLEVA no mês" value={brl(comm)} />
        <Stat label="A repassar (disponível)" value={brl(pending.available)} />
        <Stat label="A liberar (pendente)" value={brl(pending.pending)} />
      </div>
      <div className="mt-5"><Chips value={tab} onChange={setTab} options={[{ value: 'payments', label: 'Pagamentos' }, { value: 'refunds', label: `Estornos (${refs.length})` }, { value: 'payouts', label: 'Repasses' }]} /></div>
      <div className="card mt-4 divide-y divide-black/5 p-2">
        {tab === 'payments' && (!pays ? <Skeleton className="h-40" /> : pays.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum pagamento ainda.</p> : paysPage.pageItems.map((p) => (
          <div key={p.id} className="flex items-center gap-3 p-3 text-sm">
            <div className="min-w-0 flex-1"><p className="truncate font-semibold">{p.delivery_code} · {p.pickup_name}</p><p className="text-xs text-brand-muted">{dateTime(p.created_at)} · {p.method === 'pix' ? 'Pix' : p.method === 'app_credits' ? 'Créditos do app' : 'Cartão'} · {p.environment}</p></div>
            <Badge tone={st[p.status] ?? 'gray'}>{p.status}</Badge><b>{brl(p.amount_cents)}</b>
          </div>)))}
        {tab === 'refunds' && (refs.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum estorno.</p> : refsPage.pageItems.map((r) => (
          <div key={r.id} className="flex items-center gap-3 p-3 text-sm">
            <div className="min-w-0 flex-1"><p className="truncate font-semibold">{r.reason}</p><p className="text-xs text-brand-muted">{dateTime(r.created_at)}{r.error ? ` · ${r.error}` : ''}</p></div>
            <Badge tone={st[r.status] ?? 'gray'}>{r.status}</Badge><b>{brl(r.amount_cents)}</b>
          </div>)))}
        {tab === 'payouts' && (pouts.length === 0 ? <p className="p-6 text-center text-sm text-brand-muted">Nenhum repasse ainda.</p> : poutsPage.pageItems.map((p) => (
          <div key={p.id} className="flex items-center gap-3 p-3 text-sm">
            <div className="min-w-0 flex-1"><p className="truncate font-semibold">{p.courier_name}</p><p className="text-xs text-brand-muted">{p.period_start} a {p.period_end}{p.error ? ` · ${p.error}` : ''}</p></div>
            <Badge tone={st[p.status] ?? 'gray'}>{p.status}</Badge><b>{brl(p.amount_cents)}</b>
          </div>)))}
      </div>
      {tab === 'payments' && pays && <Pagination page={paysPage.page} totalPages={paysPage.totalPages} total={paysPage.total} onPage={paysPage.setPage} />}
      {tab === 'refunds' && <Pagination page={refsPage.page} totalPages={refsPage.totalPages} total={refsPage.total} onPage={refsPage.setPage} />}
      {tab === 'payouts' && <Pagination page={poutsPage.page} totalPages={poutsPage.totalPages} total={poutsPage.total} onPage={poutsPage.setPage} />}
      <p className="mt-3 text-xs text-brand-muted">Estornos com falha são reenviados automaticamente pela tarefa agendada (docs/DEPLOY.md).</p>
    </AdminPage>
  );
}
