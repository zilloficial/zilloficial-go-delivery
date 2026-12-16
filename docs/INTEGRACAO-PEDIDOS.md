# Integração com sistemas de pedidos — GO Delivery

Base genérica: qualquer PDV/sistema de pedidos integra com a chave do
lojista. O lojista gera a chave em **Perfil › Integração de pedidos**
(mostrada uma vez; guardada no servidor só com hash) e cola no sistema
dele. Ao finalizar o pedido, o sistema envia os dados e a entrega fica
pré-preenchida no GO aguardando o lojista tocar **Chamar entregador** —
ou a chamada é automática, se o lojista ativar essa opção.

## Enviar pedido finalizado

```
POST https://godelivery-api.shardweb.app/integration/orders
x-go-api-key: go_live_...        (ou Authorization: Bearer go_live_...)
Content-Type: application/json
```

```json
{
  "external_order_id": "12345",
  "customer": { "name": "Maria Silva", "phone": "66999998888" },
  "address": {
    "street": "Av. Porto Alegre", "number": "1546",
    "district": "Centro", "city": "Sorriso", "state": "MT",
    "complement": "Casa 2", "reference": "Portão azul",
    "lat": -12.5453, "lng": -55.7213
  },
  "total_cents": 5990,
  "items": [{ "name": "Pizza calabresa", "quantity": 1, "total_cents": 5990 }],
  "invoice_number": "789",
  "invoice_key": "51261212345678000195650010000007891000007890",
  "category": "food",
  "notes": "Sem cebola"
}
```

- `external_order_id` é a idempotência: reenviar o mesmo número devolve
  o pedido existente (`duplicate: true`), nunca duplica.
- `lat`/`lng` são opcionais, mas sem eles a chamada automática não
  acontece — o lojista confirma o ponto no mapa ao chamar.
- Resposta `201` (ou `200` se duplicado): `{ id, external_order_id,
  status: "waiting" | "called", duplicate, delivery_id, call_error }`.
- Chave inválida/revogada: `401`. Limite: 60 chamadas/minuto por lojista.

Consultar: `GET /integration/orders/{external_order_id}` com a mesma chave.

## Webhook de status (GO → sistema do lojista)

O lojista cadastra a URL (https) na tela de integração. A cada mudança
o GO faz `POST` com JSON e os cabeçalhos `x-go-event` e
`x-go-signature: sha256=<HMAC-SHA256 do corpo com o segredo do webhook>`
(segredo mostrado uma vez, junto com a chave). Verifique a assinatura
antes de confiar no aviso. Falhas são reenviadas com espera crescente
(até 8 tentativas).

Eventos: `delivery.searching`, `delivery.accepted` (motoboy aceitou),
`delivery.courier_at_pickup`, `delivery.picked_up` (coletada),
`delivery.courier_at_dropoff`, `delivery.delivered` (entregue),
`delivery.returning`, `delivery.returned` (devolvida),
`delivery.cancelled`, `delivery.no_courier`.

```json
{
  "event": "delivery.delivered",
  "external_order_id": "12345",
  "delivery_id": "…", "delivery_code": "GO001234",
  "delivery_status": "delivered",
  "occurred_at": "2026-12-16T12:00:00.000Z"
}
```

## Nota fiscal (NF-e/NFC-e)

Na tela de integração o lojista cola o **XML** da nota ou a **chave de
acesso** que ele já tem. Do XML o GO extrai destinatário, endereço,
valor, número e itens. Só com a chave, extrai modelo e número — o
endereço o lojista completa na tela. **O GO não consulta a SEFAZ**:
isso exigiria o certificado digital do lojista.
