import { useCallback, useEffect, useState } from 'react';
import { Bike, BookOpen, Copy, Database, Download, FileText, KeyRound, PlugZap, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BottomNav, merchantNav, Page, PageHeader } from '@/components/layout';
import { Alert, Badge, Button, Card, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { useGeocoder } from '@/hooks/useGeocode';
import { apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { baixarInstaladorPonte } from '@/lib/ponteDownload';

interface Integration {
  has_key?: boolean; key_prefix: string | null; webhook_url: string | null;
  auto_call: boolean; last_used_at?: string | null;
}
interface Order {
  id: string; external_order_id: string; source: string; status: string;
  customer_name: string | null; customer_phone: string | null;
  dropoff_address: string | null; dropoff_number: string | null;
  dropoff_district: string | null; dropoff_city: string | null; dropoff_state: string | null;
  dropoff_zip_code: string | null; dropoff_complement: string | null; dropoff_reference: string | null;
  dropoff_lat: number | null; dropoff_lng: number | null;
  total_cents: number | null; items_summary: string | null;
  invoice_number: string | null; delivery_id: string | null;
  delivery_code?: string | null; delivery_status?: string | null;
  price_total_cents?: number | null; call_error: string | null; created_at: string;
}

const brl = (c?: number | null) => c == null ? null
  : (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const SOURCE_LABEL: Record<string, string> = {
  api: 'Sistema de pedidos', nfe_xml: 'NF-e (XML)', nfce_xml: 'NFC-e (XML)', access_key: 'Nota (chave)',
};

/**
 * Integração com o sistema de pedidos: pedidos finalizados chegam
 * pré-preenchidos e o lojista só chama o entregador. Chave de API por
 * lojista, chamada automática opcional, webhook de status e importação
 * de nota por XML/chave (sem consulta à SEFAZ).
 */
export default function MerchantIntegration() {
  const [cfg, setCfg] = useState<Integration | null>(null);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<{ api_key: string; webhook_secret: string } | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [invoiceText, setInvoiceText] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ customer_name: '', customer_phone: '', dropoff_address: '', dropoff_number: '', dropoff_district: '', dropoff_city: '', dropoff_zip_code: '' });
  const geocode = useGeocoder();

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([
        apiGet<{ integration: Integration }>('/merchant/integration'),
        apiGet<{ orders: Order[] }>('/merchant/integration/orders'),
      ]);
      setCfg(a.integration);
      setWebhookUrl(a.integration.webhook_url ?? '');
      setOrders(b.orders);
    } catch (e) {
      setMsg({ tone: 'red', text: errorMessage(e) });
      setOrders([]);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const waiting = (orders ?? []).filter((o) => o.status === 'waiting');
  const done = (orders ?? []).filter((o) => o.status !== 'waiting').slice(0, 10);

  async function call(o: Order) {
    setBusy(o.id); setMsg(null);
    try {
      let coords: { lat: number; lng: number } | undefined;
      if (o.dropoff_lat == null || o.dropoff_lng == null) {
        const found = await geocode(
          `${o.dropoff_address ?? ''}, ${o.dropoff_number ?? ''} - ${o.dropoff_district ?? ''}, ${o.dropoff_city ?? ''} - ${o.dropoff_state ?? ''}${o.dropoff_zip_code ? `, CEP ${o.dropoff_zip_code}` : ''}`);
        if (!found) {
          setMsg({ tone: 'red', text: 'Não achei esse endereço no mapa. Confira o endereço do pedido e tente de novo.' });
          return;
        }
        coords = found;
      }
      const out = await apiPost<{ delivery_id: string; price_total_cents: number }>(
        `/merchant/integration/orders/${o.id}/call`, coords ?? {});
      setMsg({ tone: 'green', text: `Entregador chamado! Corrida ${brl(out.price_total_cents) ?? ''} reservada dos seus créditos.` });
      await load();
    } catch (e) {
      setMsg({ tone: 'red', text: errorMessage(e) });
      await load();
    } finally { setBusy(null); }
  }

  async function discard(o: Order) {
    setBusy(o.id);
    try {
      await apiPost(`/merchant/integration/orders/${o.id}/discard`, {});
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(null); }
  }

  async function saveEdit(o: Order) {
    setBusy(o.id);
    try {
      await apiPatch(`/merchant/integration/orders/${o.id}`, {
        customer_name: edit.customer_name || undefined,
        customer_phone: edit.customer_phone || undefined,
        dropoff_address: edit.dropoff_address || undefined,
        dropoff_number: edit.dropoff_number || undefined,
        dropoff_district: edit.dropoff_district || undefined,
        dropoff_city: edit.dropoff_city || undefined,
        dropoff_zip_code: edit.dropoff_zip_code || undefined,
        dropoff_lat: null, dropoff_lng: null,
      });
      setEditId(null);
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(null); }
  }

  async function generateKey() {
    setBusy('key'); setMsg(null);
    try {
      const out = await apiPost<{ api_key: string; webhook_secret: string }>('/merchant/integration/key', {});
      setNewKey(out);
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(null); }
  }

  async function revokeKey() {
    setBusy('key');
    try {
      await apiDelete('/merchant/integration/key');
      setNewKey(null);
      setMsg({ tone: 'green', text: 'Chave revogada. O sistema de pedidos não envia mais pedidos até gerar outra.' });
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(null); }
  }

  async function patchCfg(body: { auto_call?: boolean; webhook_url?: string | null }) {
    setBusy('cfg');
    try {
      await apiPatch('/merchant/integration', body);
      setMsg({ tone: 'green', text: 'Integração atualizada.' });
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(null); }
  }

  async function importInvoice() {
    const text = invoiceText.trim();
    if (!text) return;
    setBusy('invoice'); setMsg(null);
    try {
      const body = text.startsWith('<') ? { xml: text } : { access_key: text.replace(/\D/g, '') };
      const out = await apiPost<{ duplicate: boolean }>('/merchant/integration/invoice', body);
      setInvoiceText('');
      setMsg({ tone: 'green', text: out.duplicate ? 'Essa nota já estava importada.' : 'Nota importada! Confira o pedido abaixo e chame o entregador.' });
      await load();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(null); }
  }

  const copy = (v: string) => { void navigator.clipboard?.writeText(v); setMsg({ tone: 'green', text: 'Copiado.' }); };

  return (
    <div className="min-h-dvh bg-white">
      <PageHeader title="Integração de pedidos"
        subtitle="Pedido finalizado no seu sistema chega pronto — você só chama o entregador" />
      <Page wide>
        <Link to="/docs" className="mb-4 flex min-h-[44px] items-center gap-2 rounded-2xl bg-brand-orangeSoft px-4 py-3 text-sm font-semibold text-brand-orange">
          <BookOpen className="h-5 w-5 shrink-0" />
          Documentação da integração — página privada para você e o programador do seu sistema
        </Link>
        {msg && <div className="mb-4"><Alert tone={msg.tone === 'green' ? 'green' : 'red'}>{msg.text}</Alert></div>}

        <h2 className="font-display text-lg font-extrabold">Aguardando chamada ({waiting.length})</h2>
        {orders === null ? <Skeleton className="mt-3 h-32" /> : waiting.length === 0 ? (
          <Card className="mt-3 text-sm text-brand-muted">
            Nenhum pedido aguardando. Quando seu sistema finalizar um pedido, ele aparece aqui
            com cliente e endereço preenchidos.
          </Card>
        ) : (
          <div className="mt-3 space-y-3">
            {waiting.map((o) => (
              <Card key={o.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-display font-extrabold">Pedido {o.external_order_id}</p>
                  <Badge>{SOURCE_LABEL[o.source] ?? o.source}</Badge>
                  {o.invoice_number && <Badge>Nota {o.invoice_number}</Badge>}
                  {o.total_cents != null && <span className="ml-auto font-bold">{brl(o.total_cents)}</span>}
                </div>
                <p className="mt-1 text-sm">
                  <strong>{o.customer_name ?? 'Cliente não informado'}</strong>
                  {o.customer_phone ? ` · ${o.customer_phone}` : ' · sem telefone'}
                </p>
                <p className="text-sm text-brand-muted">
                  {o.dropoff_address
                    ? `${o.dropoff_address}, ${o.dropoff_number ?? 'S/N'}${o.dropoff_complement ? ` - ${o.dropoff_complement}` : ''} - ${o.dropoff_district ?? ''}${o.dropoff_city ? `, ${o.dropoff_city}` : ''}${o.dropoff_state ? `/${o.dropoff_state}` : ''}${o.dropoff_zip_code ? ` · CEP ${o.dropoff_zip_code}` : ''}`
                    : 'Sem endereço de entrega (retirada no balcão?) — complete para chamar ou descarte.'}
                </p>
                {o.items_summary && <p className="mt-1 text-xs text-brand-muted">{o.items_summary}</p>}
                {o.call_error && <p className="mt-1 text-xs font-semibold text-red-600">{o.call_error}</p>}

                {editId === o.id ? (
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <Field label="Cliente"><Input value={edit.customer_name} onChange={(e) => setEdit({ ...edit, customer_name: e.target.value })} /></Field>
                    <Field label="Telefone"><Input value={edit.customer_phone} onChange={(e) => setEdit({ ...edit, customer_phone: e.target.value })} inputMode="tel" /></Field>
                    <Field label="Rua"><Input value={edit.dropoff_address} onChange={(e) => setEdit({ ...edit, dropoff_address: e.target.value })} /></Field>
                    <Field label="Número"><Input value={edit.dropoff_number} onChange={(e) => setEdit({ ...edit, dropoff_number: e.target.value })} /></Field>
                    <Field label="Bairro"><Input value={edit.dropoff_district} onChange={(e) => setEdit({ ...edit, dropoff_district: e.target.value })} /></Field>
                    <Field label="Cidade"><Input value={edit.dropoff_city} onChange={(e) => setEdit({ ...edit, dropoff_city: e.target.value })} /></Field>
                    <Field label="CEP"><Input value={edit.dropoff_zip_code} onChange={(e) => setEdit({ ...edit, dropoff_zip_code: e.target.value })} inputMode="numeric" /></Field>
                    <div className="flex gap-2 sm:col-span-2">
                      <Button loading={busy === o.id} onClick={() => void saveEdit(o)}>Salvar</Button>
                      <Button variant="outline" onClick={() => setEditId(null)}>Cancelar</Button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button loading={busy === o.id} onClick={() => void call(o)}>
                      <Bike className="mr-1 h-4 w-4" /> Chamar entregador
                    </Button>
                    <Button variant="outline" onClick={() => {
                      setEdit({
                        customer_name: o.customer_name ?? '', customer_phone: o.customer_phone ?? '',
                        dropoff_address: o.dropoff_address ?? '', dropoff_number: o.dropoff_number ?? '',
                        dropoff_district: o.dropoff_district ?? '', dropoff_city: o.dropoff_city ?? '',
                        dropoff_zip_code: o.dropoff_zip_code ?? '',
                      });
                      setEditId(o.id);
                    }}>Completar dados</Button>
                    <Button variant="outline" loading={busy === o.id} onClick={() => void discard(o)}>
                      <Trash2 className="mr-1 h-4 w-4" /> Descartar
                    </Button>
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}

        {done.length > 0 && (
          <>
            <h2 className="mt-6 font-display text-lg font-extrabold">Recentes</h2>
            <Card className="mt-3 divide-y divide-black/5 p-2">
              {done.map((o) => (
                <div key={o.id} className="flex items-center gap-3 p-3 text-sm">
                  <span className="flex-1">
                    <span className="block font-semibold">Pedido {o.external_order_id} · {o.customer_name ?? ''}</span>
                    <span className="block text-xs text-brand-muted">
                      {o.status === 'called' ? `Entrega ${o.delivery_code ?? ''} · ${o.delivery_status ?? ''}` : 'Descartado'}
                    </span>
                  </span>
                  {o.price_total_cents != null && <span className="font-bold">{brl(o.price_total_cents)}</span>}
                  {o.delivery_id && <Link className="font-semibold text-brand-orange" to={`/lojista/entregas/${o.delivery_id}`}>Ver</Link>}
                </div>
              ))}
            </Card>
          </>
        )}

        <h2 className="mt-6 font-display text-lg font-extrabold">Importar nota fiscal</h2>
        <Card className="mt-3 space-y-3">
          <p className="text-sm text-brand-muted">
            Cole o <strong>XML</strong> da NF-e/NFC-e ou a <strong>chave de acesso</strong> que você já tem.
            Do XML puxamos cliente, endereço, valor e itens. Só com a chave, o endereço você completa aqui.
            A GOLEVA não consulta a SEFAZ (isso exigiria seu certificado digital).
          </p>
          <Textarea value={invoiceText} onChange={(e) => setInvoiceText(e.target.value)}
            placeholder="Cole o XML da nota ou os 44 dígitos da chave de acesso" rows={4} />
          <Button loading={busy === 'invoice'} disabled={!invoiceText.trim()} onClick={() => void importInvoice()}>
            <FileText className="mr-1 h-4 w-4" /> Importar nota
          </Button>
        </Card>

        <h2 className="mt-6 font-display text-lg font-extrabold">Ponte para o sistema da loja (MySQL)</h2>
        <Card className="mt-3 space-y-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Database className="h-5 w-5" /></span>
            <div className="flex-1">
              <p className="font-semibold">Configure uma vez só, no computador da loja</p>
              <p className="text-sm text-brand-muted">
                A ponte pega os dados do <strong className="text-brand-black">cupom fiscal</strong> que
                seu sistema emite — cliente, telefone, endereço de entrega, valor, número do cupom e
                itens — e manda para a GOLEVA já preenchidos: você só chama o entregador. Ela só lê o
                banco, não altera nada no seu sistema, e depois de configurada roda sozinha, sem
                precisar configurar de novo a cada pedido ou atualização.
              </p>
            </div>
          </div>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-brand-muted">
            <li>Baixe o instalador e descompacte a pasta.</li>
            <li>Clique em <strong className="text-brand-black">instalar</strong> e responda só os dados do banco e a <strong className="text-brand-black">chave gerada aqui nesta tela</strong> (logo abaixo).</li>
            <li>Ele encontra sozinho a tabela de pedidos/cupons e mostra um <strong className="text-brand-black">cupom de exemplo</strong> — você só confirma com um “sim”. Pronto: configura uma vez só.</li>
          </ol>
          <Button onClick={() => {
            baixarInstaladorPonte();
            setMsg({ tone: 'green', text: 'Instalador baixado. Descompacte a pasta e clique em instalar no computador da loja.' });
          }}>
            <Download className="mr-1 h-4 w-4" /> Baixar instalador
          </Button>
          <p className="text-xs text-brand-muted">
            Windows: se aparecer o aviso de proteção do Windows, toque em
            “Mais informações” e depois “Executar assim mesmo”.
          </p>
        </Card>

        <h2 className="mt-6 font-display text-lg font-extrabold">Seu sistema de pedidos</h2>
        <Card className="mt-3 space-y-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><KeyRound className="h-5 w-5" /></span>
            <div className="flex-1">
              <p className="font-semibold">Chave de integração</p>
              <p className="text-xs text-brand-muted">
                {cfg?.has_key
                  ? `Ativa (${cfg.key_prefix}…)${cfg.last_used_at ? ` · último uso ${new Date(cfg.last_used_at).toLocaleString('pt-BR')}` : ''}. Cole a chave no seu sistema de pedidos.`
                  : 'Gere a chave e cole no seu sistema de pedidos. Ela é mostrada uma única vez.'}
              </p>
            </div>
          </div>
          {newKey && (
            <div className="space-y-2 rounded-2xl bg-brand-orangeSoft p-3 text-sm">
              <p className="font-bold">Guarde agora — não mostramos de novo:</p>
              <p className="break-all"><strong>Chave:</strong> {newKey.api_key}
                <button className="ml-2 text-brand-orange" onClick={() => copy(newKey.api_key)} aria-label="Copiar chave"><Copy className="inline h-4 w-4" /></button></p>
              <p className="break-all"><strong>Segredo do webhook:</strong> {newKey.webhook_secret}
                <button className="ml-2 text-brand-orange" onClick={() => copy(newKey.webhook_secret)} aria-label="Copiar segredo"><Copy className="inline h-4 w-4" /></button></p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button loading={busy === 'key'} onClick={() => void generateKey()}>
              <PlugZap className="mr-1 h-4 w-4" /> {cfg?.has_key ? 'Gerar nova chave' : 'Gerar chave'}
            </Button>
            {cfg?.has_key && (
              <Button variant="outline" loading={busy === 'key'} onClick={() => void revokeKey()}>Revogar chave</Button>
            )}
          </div>

          <label className="flex items-center justify-between gap-3 rounded-2xl bg-black/[0.03] p-3">
            <span>
              <span className="block font-semibold">Chamada automática</span>
              <span className="block text-xs text-brand-muted">
                Pedido que chegar já chama o entregador sozinho (precisa de localização no pedido e saldo em créditos).
                Desligado, fica aguardando você tocar em Chamar.
              </span>
            </span>
            <input type="checkbox" className="h-6 w-6 accent-brand-orange"
              checked={!!cfg?.auto_call} disabled={busy === 'cfg' || !cfg}
              onChange={(e) => void patchCfg({ auto_call: e.target.checked })} />
          </label>

          <Field label="URL de webhook de status (https, opcional)">
            <div className="flex gap-2">
              <Input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://seusistema.com.br/go-webhook" />
              <Button variant="outline" loading={busy === 'cfg'}
                onClick={() => void patchCfg({ webhook_url: webhookUrl.trim() || null })}>Salvar</Button>
            </div>
          </Field>
          <p className="text-xs text-brand-muted">
            Avisamos seu sistema a cada mudança (aceita, coletada, entregue, devolvida, cancelada),
            com assinatura para ele confiar no aviso. Documentação para o programador do seu sistema:{' '}
            <Link className="font-semibold text-brand-orange" to="/docs">página privada /docs</Link>{' '}
            (só abre logado como lojista ou Admin).
          </p>
        </Card>
      </Page>
      <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}
