import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check, Copy, KeyRound, Lock, PlugZap } from 'lucide-react';
import { Page } from '@/components/layout';
import { Card } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';

/**
 * Documentação da integração de pedidos dentro do app (/docs).
 * Página privada: só lojista e Admin logados (RequireRoles no App).
 * Conteúdo espelha docs/INTEGRACAO-PEDIDOS.md — exemplos sempre com
 * chave fictícia, nunca a chave real de nenhum lojista.
 */

function Code({ children, label }: { children: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(children);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="overflow-hidden rounded-2xl bg-brand-black text-white">
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        <span className="text-xs font-semibold uppercase tracking-wide text-white/60">{label}</span>
        <button onClick={copy} aria-label={`Copiar ${label}`}
          className="flex min-h-[36px] items-center gap-1 rounded-lg px-2 text-xs font-semibold text-white/80 hover:text-white">
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 pb-4 pt-1 text-[13px] leading-relaxed">{children}</pre>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="font-display text-xl font-extrabold">{title}</h2>
      <div className="mt-3 space-y-3 text-base leading-relaxed text-brand-black/90">{children}</div>
    </section>
  );
}

const C = ({ children }: { children: ReactNode }) => (
  <code className="rounded-md bg-brand-orangeSoft px-1.5 py-0.5 font-mono text-[13px] font-semibold text-brand-orangeDeep">{children}</code>
);

export default function IntegrationDocs() {
  const { profile } = useAuth();
  const backTo = profile?.role === 'admin' ? '/admin' : '/lojista/integracao';
  const backLabel = profile?.role === 'admin' ? 'Voltar ao Admin' : 'Voltar à Integração';

  return (
    <div className="min-h-dvh bg-white">
      <header className="bg-brand-black text-white">
        <div className="mx-auto w-full max-w-3xl px-4 pb-8 pt-6 safe-top [--safe-top-pad:1.5rem]">
          <Link to={backTo} className="inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-white/80 hover:text-white">
            <ArrowLeft className="h-4 w-4" /> {backLabel}
          </Link>
          <div className="mt-2 flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-orange">
              <PlugZap className="h-6 w-6" />
            </span>
            <div>
              <h1 className="font-display text-2xl font-extrabold leading-tight">
                Integração com sistemas de pedidos
              </h1>
              <p className="mt-1 text-sm text-white/70">
                Documentação para o programador do sistema da loja conectar com a GOLEVA.
              </p>
            </div>
          </div>
          <p className="mt-4 flex items-start gap-2 rounded-2xl bg-white/10 p-3 text-sm text-white/90">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Página privada, só para lojista e equipe GOLEVA logados. Não existe chave pública:
              cada loja usa a <strong>chave privada dela</strong>, e cada lojista só enxerga os
              pedidos da própria loja. Os exemplos abaixo usam chave fictícia.
            </span>
          </p>
        </div>
      </header>

      <Page className="pb-10 md:pb-10">
        <div className="mx-auto w-full max-w-3xl pb-10">
          <p className="mt-6 text-base leading-relaxed text-brand-black/90">
            Qualquer PDV/sistema de pedidos integra com a chave do lojista. O lojista gera a
            chave em <strong>Perfil › Integração de pedidos</strong> (mostrada uma única vez;
            guardada no servidor só com hash) e cola no sistema dele. Ao finalizar o pedido, o
            sistema envia os dados e a entrega fica pré-preenchida na GOLEVA aguardando o lojista
            tocar <strong>Chamar entregador</strong> — ou a chamada é automática, se o lojista
            ativar essa opção.
          </p>

          <Section title="Enviar pedido finalizado">
            <Code label="Requisição">{`POST https://godelivery-api.shardweb.app/integration/orders
x-go-api-key: go_live_EXEMPLO_FICTICIO_NAO_E_CHAVE_REAL
Content-Type: application/json`}</Code>
            <p className="flex items-start gap-2 text-sm text-brand-muted">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                A chave do exemplo é fictícia. A chave real é a gerada na tela de Integração da
                loja — trate como senha: nunca publique, nunca compartilhe entre lojas. Também
                aceitamos <C>Authorization: Bearer &lt;sua chave&gt;</C>.
              </span>
            </p>
            <Code label="Corpo (JSON)">{`{
  "external_order_id": "12345",
  "customer": { "name": "Maria Silva", "phone": "66999998888" },
  "address": {
    "street": "Av. Porto Alegre", "number": "1546",
    "district": "Centro", "city": "Sorriso", "state": "MT",
    "complement": "Casa 2", "reference": "Portão azul", "zip_code": "78890000",
    "lat": -12.5453, "lng": -55.7213
  },
  "total_cents": 5990,
  "items": [{ "name": "Pizza calabresa", "quantity": 1, "total_cents": 5990 }],
  "invoice_number": "789",
  "invoice_key": "51261212345678000195650010000007891000007890",
  "category": "food",
  "notes": "Sem cebola"
}`}</Code>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <C>external_order_id</C> é a idempotência: reenviar o mesmo número devolve o
                pedido existente (<C>duplicate: true</C>), nunca duplica.
              </li>
              <li>
                Envie as informações de entrega de <strong>todos os clientes, em todo pedido</strong>:
                nome, telefone e endereço completo (rua, número, complemento, bairro, cidade,
                UF e <C>zip_code</C>/CEP).
              </li>
              <li>
                Pedido sem endereço (retirada no balcão) também pode ser enviado: fica
                aguardando na tela do lojista com o motivo, sem inventar endereço; a chamada
                exige os dados completos.
              </li>
              <li>
                <C>lat</C>/<C>lng</C> são opcionais, mas sem eles a chamada automática não
                acontece — o lojista confirma o ponto no mapa ao chamar.
              </li>
              <li>
                Resposta <C>201</C> (ou <C>200</C> se duplicado):{' '}
                <C>{'{ id, external_order_id, status: "waiting" | "called", duplicate, delivery_id, call_error }'}</C>.
              </li>
              <li>Chave inválida ou revogada: <C>401</C>. Limite: 60 chamadas/minuto por lojista.</li>
            </ul>
            <p>
              Consultar um pedido enviado:{' '}
              <C>GET /integration/orders/{'{external_order_id}'}</C> com a mesma chave. A consulta
              só encontra pedidos da loja dona da chave.
            </p>
          </Section>

          <Section title="Webhook de status (GOLEVA → sistema da loja)">
            <p>
              O lojista cadastra a URL (https) na tela de integração. A cada mudança a GOLEVA faz{' '}
              <C>POST</C> com JSON e os cabeçalhos <C>x-go-event</C> e{' '}
              <C>x-go-signature: sha256=&lt;HMAC-SHA256 do corpo com o segredo do webhook&gt;</C>{' '}
              (segredo mostrado uma única vez, junto com a chave). Verifique a assinatura antes
              de confiar no aviso. Falhas são reenviadas com espera crescente (até 8 tentativas).
            </p>
            <Card className="p-4">
              <p className="text-sm font-semibold">Eventos</p>
              <p className="mt-2 flex flex-wrap gap-1.5">
                {[
                  'delivery.searching', 'delivery.accepted', 'delivery.courier_at_pickup',
                  'delivery.picked_up', 'delivery.courier_at_dropoff', 'delivery.delivered',
                  'delivery.returning', 'delivery.returned', 'delivery.cancelled',
                  'delivery.no_courier',
                ].map((e) => (
                  <span key={e} className="rounded-full bg-brand-orangeSoft px-2.5 py-1 font-mono text-xs font-semibold text-brand-orange">{e}</span>
                ))}
              </p>
              <p className="mt-2 text-sm text-brand-muted">
                accepted = motoboy aceitou · picked_up = coletada · delivered = entregue ·
                returned = devolvida à loja.
              </p>
            </Card>
            <Code label="Aviso recebido (JSON)">{`{
  "event": "delivery.delivered",
  "external_order_id": "12345",
  "delivery_id": "…", "delivery_code": "GO001234",
  "delivery_status": "delivered",
  "occurred_at": "2026-12-16T12:00:00.000Z"
}`}</Code>
          </Section>

          <Section title="Nota fiscal (NF-e/NFC-e)">
            <p>
              Na tela de integração o lojista cola o <strong>XML</strong> da nota ou a{' '}
              <strong>chave de acesso</strong> que ele já tem. Do XML a GOLEVA extrai destinatário,
              endereço, valor, número e itens. Só com a chave, extrai modelo e número — o
              endereço o lojista completa na tela. <strong>A GOLEVA não consulta a SEFAZ</strong>:
              isso exigiria o certificado digital do lojista.
            </p>
          </Section>

          <Section title="Privacidade e segurança">
            <ul className="list-disc space-y-1.5 pl-5">
              <li>Não há chave pública nem acesso anônimo: toda rota de integração exige a chave privada da loja ou o login do lojista.</li>
              <li>Cada chave pertence a uma única loja; pedidos, chave e webhook de uma loja nunca aparecem para outra.</li>
              <li>A chave é mostrada uma única vez e guardada no servidor só com hash. Perdeu ou vazou? Gere outra na tela de Integração — a antiga para de funcionar na hora.</li>
              <li>O aviso de status vai assinado; confira o <C>x-go-signature</C> antes de atualizar seu sistema.</li>
            </ul>
          </Section>

          <p className="mt-10 text-sm text-brand-muted">
            Dúvida na integração? Fale com o suporte GOLEVA pelo app.
          </p>
        </div>
      </Page>
    </div>
  );
}
