import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.DATABASE_URL ??= 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret';

const routes = readFileSync(new URL('../src/routes/integration.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/0038_integracao_pedidos.sql', import.meta.url), 'utf8');
const {
  generateIntegrationKey, hashIntegrationKey, integrationKeyMatches,
  parseAccessKey, parseInvoiceXml, signWebhook, validAccessKey,
  verifyWebhookSignature, webhookEventForStatus,
} = await import('../dist/integration.js');

test('chave inválida recusada: só o hash fica guardado e a comparação é exata', () => {
  const key = generateIntegrationKey();
  const hash = hashIntegrationKey(key);
  assert.ok(key.startsWith('go_live_'));
  assert.notEqual(hash, key);
  assert.equal(integrationKeyMatches(key, hash), true);
  assert.equal(integrationKeyMatches('go_live_errada', hash), false);
  assert.equal(integrationKeyMatches('', hash), false);
  assert.equal(integrationKeyMatches(key, null), false);
  // Rota pública autentica pela chave e recusa revogada; rate limit por lojista.
  assert.match(routes, /invalid_api_key/);
  assert.match(routes, /key_revoked_at/);
  assert.match(routes, /hitRateLimit\(db, `integration:\$\{row\.merchant_id\}`, 60\)/);
  // Chave mostrada uma vez: GET nunca devolve a chave nem o segredo.
  assert.doesNotMatch(routes, /select[^;]*key_hash[^;]*from public\.merchant_integrations where merchant_id/);
});

test('pedido duplicado não duplica: idempotência por número do pedido', () => {
  assert.match(migration, /unique \(merchant_id, external_order_id\)/);
  assert.match(routes, /on conflict \(merchant_id, external_order_id\) do nothing/);
  assert.match(routes, /duplicate: result\.duplicate/);
  // Dois toques/chamada automática também não criam duas entregas.
  assert.match(routes, /status === 'called' && fresh\.delivery_id/);
});

test('pré-preenchido chama com preço certo: mesma cotação e reserva de créditos', () => {
  assert.match(routes, /computeRouteMulti/);
  assert.match(routes, /priceWithZone\(route\.distance_m, settings, zone\)/);
  assert.match(routes, /insert into public\.delivery_quotes/);
  assert.match(routes, /delivery_credit_reservations/);
  assert.match(routes, /insufficient_credits/);
  assert.match(routes, /start_search\(\$1, 'payment_confirmed'\)/);
  // Chamada automática só se o lojista ativar; falha deixa aguardando com motivo.
  assert.match(routes, /auto_call/);
  assert.match(routes, /call_error/);
});

const XML = `<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe51261212345678000195650010000007891000007890">
<ide><mod>65</mod><nNF>789</nNF></ide>
<emit><xNome>Loja Teste</xNome></emit>
<dest><xNome>Maria Silva</xNome><enderDest><xLgr>Av. Porto Alegre</xLgr><nro>1546</nro>
<xCpl>Casa 2</xCpl><xBairro>Centro</xBairro><xMun>Sorriso</xMun><UF>MT</UF>
<fone>66999998888</fone></enderDest></dest>
<det nItem="1"><prod><xProd>Pizza calabresa</xProd><qCom>2.0000</qCom><vProd>119.80</vProd></prod></det>
<total><ICMSTot><vNF>119.80</vNF></ICMSTot></total>
</infNFe></NFe></nfeProc>`;

test('XML de nota extrai destinatário, endereço, valor e itens', () => {
  const d = parseInvoiceXml(XML);
  assert.equal(d.source, 'nfce_xml');
  assert.equal(d.invoice_number, '789');
  assert.equal(d.invoice_key, '51261212345678000195650010000007891000007890');
  assert.equal(d.customer_name, 'Maria Silva');
  assert.equal(d.customer_phone, '66999998888');
  assert.equal(d.address, 'Av. Porto Alegre');
  assert.equal(d.number, '1546');
  assert.equal(d.district, 'Centro');
  assert.equal(d.city, 'Sorriso');
  assert.equal(d.state, 'MT');
  assert.equal(d.total_cents, 11980);
  assert.deepEqual(d.items, [{ name: 'Pizza calabresa', quantity: 2, total_cents: 11980 }]);
  assert.equal(parseInvoiceXml('<html>oi</html>'), null);
});

test('chave de acesso: valida dígito e extrai número, sem inventar endereço', () => {
  // Monta uma chave com dígito verificador correto.
  const base = '5126121234567800019565001000000789100000789';
  let sum = 0; let w = 2;
  for (let i = 42; i >= 0; i--) { sum += Number(base[i]) * w; w = w === 9 ? 2 : w + 1; }
  const rest = sum % 11;
  const key = base + String(rest === 0 || rest === 1 ? 0 : 11 - rest);
  assert.equal(validAccessKey(key), true);
  assert.equal(validAccessKey(key.slice(0, 43) + String((Number(key[43]) + 1) % 10)), false);
  const d = parseAccessKey(key);
  assert.equal(d.invoice_number, '789');
  assert.equal(d.address, null);
  assert.equal(d.customer_name, null);
});

test('webhook assinado, com retry e eventos de status', () => {
  const body = JSON.stringify({ event: 'delivery.delivered', external_order_id: '12345' });
  const sig = signWebhook('whsec_teste', body);
  assert.ok(sig.startsWith('sha256='));
  assert.equal(verifyWebhookSignature('whsec_teste', body, sig), true);
  assert.equal(verifyWebhookSignature('whsec_outro', body, sig), false);
  assert.equal(verifyWebhookSignature('whsec_teste', body + 'x', sig), false);
  assert.equal(webhookEventForStatus('courier_assigned'), 'delivery.accepted');
  assert.equal(webhookEventForStatus('picked_up'), 'delivery.picked_up');
  assert.equal(webhookEventForStatus('delivered'), 'delivery.delivered');
  assert.equal(webhookEventForStatus('returned'), 'delivery.returned');
  assert.equal(webhookEventForStatus('cancelled'), 'delivery.cancelled');
  assert.match(routes, /x-go-signature/);
  assert.match(routes, /attempts >= 8|'failed'/);
  assert.match(migration, /unique \(integrated_order_id, event\)/);
});

test('privacidade: lojista só vê os pedidos dele, sem chave pública', () => {
  // Toda rota do lojista logado exige papel merchant e escopa pelo dono
  // da sessão (req.user.id) — nunca por id vindo do corpo/query.
  const merchantRoutes = routes.match(/app\.(get|post|patch|delete)\('\/merchant\/integration[^']*'/g) ?? [];
  assert.ok(merchantRoutes.length >= 8);
  assert.equal((routes.match(/requireAuth\('merchant'\)/g) ?? []).length, merchantRoutes.length);
  // Listar, editar, chamar, descartar e importar: sempre merchant_id = dono.
  assert.match(routes, /where o\.merchant_id = \$1/);
  assert.match(routes, /where id = \$1 and merchant_id = \$2 and status = 'waiting' returning \*/);
  assert.match(routes, /where id = \$1 and merchant_id = \$2 for update/);
  // Descartar pedido de outro: 404 sem vazar existência nem auditar.
  assert.match(routes, /status = 'waiting' returning id/);
  assert.match(routes, /if \(!discarded\) throw new ApiError\(404, 'order_not_found'/);
  // Chave/webhook: só a linha do próprio lojista; GET não devolve segredo.
  assert.match(routes, /from public\.merchant_integrations where merchant_id = \$1/);
  assert.doesNotMatch(routes, /select[^;]*webhook_secret[^;]*from public\.merchant_integrations where merchant_id/);
  // API do sistema: sem chave (ou revogada) recusa; consulta escopada
  // pelo lojista dono da chave, mesmo adivinhando o external_order_id.
  assert.match(routes, /if \(!key\) throw new ApiError\(401, 'invalid_api_key', 'Chave de integração ausente\.'\)/);
  assert.match(routes, /where o\.merchant_id = \$1 and o\.external_order_id = \$2/);
  // Nenhuma rota de integração sem autenticação além das duas da API
  // (que autenticam pela chave privada dentro do handler).
  const apiRoutes = routes.match(/app\.(get|post)\('\/integration\/orders[^']*'/g) ?? [];
  assert.equal(apiRoutes.length, 2);
  assert.equal((routes.match(/await merchantByApiKey\(req\)/g) ?? []).length, 2);
});

test('todo pedido puxa entrega do cliente: CEP guardado e balcão aguardando com motivo', () => {
  const cep = readFileSync(new URL('../migrations/0039_cep_entrega.sql', import.meta.url), 'utf8');
  assert.match(cep, /integrated_orders add column if not exists dropoff_zip_code/);
  assert.match(cep, /deliveries add column if not exists dropoff_zip_code/);
  // CEP entra validado (8 dígitos) e vai para o pedido e para a entrega.
  assert.match(routes, /zip_code: z\.string\(\)\.transform\(digits\)/);
  assert.match(routes, /dropoff_zip_code, dropoff_lat, dropoff_lng/);
  assert.match(routes, /order\.dropoff_zip_code, dropoff\.lat/);
  // Sem endereço/telefone (retirada no balcão): aceita, fica aguardando
  // com motivo claro, sem inventar endereço; chamar exige dados completos.
  assert.match(routes, /function missingDeliveryInfo/);
  assert.match(routes, /retirada no balcão/);
  assert.match(routes, /street: z\.string\(\)\.trim\(\)\.max\(300\)\.optional\(\)\.default\(''\)/);
  assert.match(routes, /b\.address\.street \|\| null/);
  assert.match(routes, /incomplete_order/);
});
