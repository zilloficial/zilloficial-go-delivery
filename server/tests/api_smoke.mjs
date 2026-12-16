// Teste de fumaça da API com o painel administrativo (rode com a API no ar):
//   API=http://localhost:3999 SETUP_EMAIL=... SETUP_CODE=... node tests/api_smoke.mjs
const API = process.env.API ?? 'http://localhost:3999';
const SETUP_EMAIL = process.env.SETUP_EMAIL ?? 'super@teste.dev';
const SETUP_CODE = process.env.SETUP_CODE ?? 'ci-setup-9f27c1a4b8d3e6f05a2c7b91';
let failures = 0;

async function call(method, path, body, token, form) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const WEBHOOK_TOKEN = process.env.WEBHOOK_TOKEN ?? 'teste-webhook';
// Webhook do gateway simulado (ambiente de teste: GO_TEST_PAYMENTS=1 +
// ASAAS_WEBHOOK_TOKEN no servidor). Evento único por chamada.
let webhookSeq = 0;
async function webhook(event, payment) {
  const res = await fetch(API + '/webhooks/asaas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'asaas-access-token': WEBHOOK_TOKEN },
    body: JSON.stringify({ id: `evt-teste-${++webhookSeq}`, event, payment }),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
function ok(cond, msg, extra) {
  if (cond) console.log(`ok - ${msg}`);
  else { failures++; console.log(`FALHOU - ${msg}`, extra ? JSON.stringify(extra) : ''); }
}

// ---- primeiro acesso do superadmin
let r = await call('POST', '/admin/setup', { email: SETUP_EMAIL, code: 'errado-000', full_name: 'Super Admin', password: 'senha1234' });
ok(r.status === 401, 'código de ativação errado é recusado', r);
r = await call('POST', '/admin/setup', { email: 'outro@teste.dev', code: SETUP_CODE, full_name: 'Super Admin', password: 'senha1234' });
ok(r.status === 401, 'e-mail diferente do SUPERADMIN_EMAIL é recusado', r);
r = await call('POST', '/admin/setup', { email: SETUP_EMAIL, code: SETUP_CODE, full_name: 'Super Admin', password: 'senha1234' });
ok(r.status === 201 && r.data.access_token, 'primeiro acesso cria o superadmin e já entra', r);
let sa = r.data.access_token;
r = await call('POST', '/admin/setup', { email: SETUP_EMAIL, code: 'errado-000', password: 'nova12345' });
ok(r.status === 401, 'redefinir senha com código errado é recusado', r);
r = await call('GET', '/admin/setup');
ok(r.data.available === true && r.data.mode === 'reset', 'depois do primeiro acesso a tela vira redefinição de senha', r);
r = await call('POST', '/admin/setup', { email: SETUP_EMAIL, code: SETUP_CODE, password: 'nova12345' });
ok(r.status === 201 && r.data.access_token && r.data.user.role === 'admin', 'superadmin redefine a senha com o código e entra', r);
sa = r.data.access_token; // reset derruba tokens antigos (session_version)
r = await call('POST', '/auth/login', { email: SETUP_EMAIL, password: 'senha1234' });
ok(r.status !== 200, 'senha antiga deixa de valer', r);
r = await call('POST', '/auth/login', { email: SETUP_EMAIL, password: 'nova12345' });
ok(r.status === 200 && r.data.user.role === 'admin', 'superadmin entra pelo login normal com a nova senha', r);
r = await call('GET', '/admin/me', undefined, sa);
ok(r.data.admin?.is_superadmin === true && r.data.admin.permissions.length === 11 && r.data.admin.permissions.includes('releases') && !r.data.admin.permissions.includes('promotions'), 'superadmin com as 11 áreas (sem promoções/banners, com versão do app)', r);

// ---- convite da equipe por link
r = await call('POST', '/admin/invites', { email: 'ops@teste.dev', full_name: 'Operador Teste', permissions: ['couriers', 'deliveries', 'releases'] }, sa);
ok(r.status === 201 && r.data.link.startsWith('https://godelivery.shardweb.app/admin/convite/'), 'convite gera link para enviar', r);
const token = r.data.token;
r = await call('GET', `/admin/invites/by-token/${token}`);
ok(r.data.invite?.full_name === 'Operador Teste', 'link do convite mostra nome e e-mail', r);
r = await call('POST', '/admin/invites/accept', { token, password: 'fraca' });
ok(r.status === 400, 'senha fraca recusada no aceite', r);
r = await call('POST', '/admin/invites/accept', { token, password: 'operador123' });
ok(r.status === 201 && r.data.access_token, 'convidado define a senha e entra', r);
const ops = r.data.access_token;
r = await call('POST', '/admin/invites/accept', { token, password: 'operador123' });
ok(r.status === 404, 'link de convite não pode ser reutilizado', r);
r = await call('GET', '/admin/finance', undefined, ops);
ok(r.status === 403 && r.data.error === 'forbidden_permission', 'operador sem área financeira é barrado', r);
r = await call('GET', '/admin/couriers', undefined, ops);
ok(r.status === 200 && Array.isArray(r.data.couriers), 'operador acessa motoboys', r);

// ---- lojista (sem promoções nem banners)
r = await call('POST', '/auth/signup', { email: 'loja@teste.dev', password: 'loja12345', metadata: { role: 'merchant', full_name: 'Ana Lojista', trade_name: 'Padaria Teste' } });
ok(r.status === 201, 'lojista se cadastra', r);
const shop = r.data.access_token;
r = await call('GET', '/admin/dashboard', undefined, shop);
ok(r.status === 403, 'lojista não acessa o painel', r);
r = await call('POST', '/admin/promotions', { code: 'bemvindo', title: 'Primeira entrega', discount_type: 'percent', discount_value: 5000 }, sa);
ok(r.status === 404, 'rota de promoções removida', r);
r = await call('GET', '/admin/banners', undefined, sa);
ok(r.status === 404, 'rota admin de banners removida', r);
r = await call('GET', '/banners', undefined, shop);
ok(r.status === 404, 'rota pública de banners removida', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 }, coupon: 'BEMVINDO' }, shop);
ok(r.status === 200 && r.data.quote.total_cents > 0 && !r.data.quote.discount_cents && !r.data.coupon_error,
  'cotação ignora cupom e cobra o valor cheio', r);
r = await call('GET', '/merchant/couriers-near?lat=-12.545&lng=-55.711', undefined, shop);
ok(r.status === 200 && Array.isArray(r.data.couriers) && typeof r.data.offline_count === 'number',
  'lojista (legacy/aprovado) vê entregadores próximos e contagem offline', r);
r = await call('GET', '/merchant/couriers-near?lat=-12.545&lng=-55.711', undefined, sa);
ok(r.status === 403, 'admin não usa a tela de entregadores do lojista', r);
// Paradas precisam bater com a cotação (rota curta não vira rota longa)
r = await call('POST', '/deliveries/quote', {
  pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 },
  stops: [{ lat: -12.565, lng: -55.725 }],
}, shop);
ok(!!r.data.quote, 'cotação com parada para o teste de paradas', r);
r = await call('POST', '/deliveries', {
  quote_id: r.data.quote?.id, payment_method: 'app_credits',
  pickup: { name: 'Padaria Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente', phone: '66999990003' },
  dropoff: { address: 'Rua B', number: '20', district: 'Centro' },
  package: { category: 'food', size: 'small' },
  stops: [
    { recipient_name: 'Cliente', address: 'Rua B', number: '20', district: 'Centro', lat: -12.56, lng: -55.72 },
    { recipient_name: 'Longe', address: 'Rua Longe', number: '1', district: 'Centro', lat: -12.9, lng: -56.1 },
  ],
}, shop);
ok(r.status === 422 && r.data.error === 'stops_mismatch',
  'parada fora da cotação é recusada (sem rota longa pelo preço da curta)', r);
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const form = new FormData(); form.append('file', new Blob([png], { type: 'image/png' }), 'banner.png');
r = await call('POST', '/uploads/banners', undefined, sa, form);
ok(r.status === 404, 'bucket de banners removido', r);

// ---- bloqueio
const me = await call('GET', '/me', undefined, shop);
r = await call('POST', `/admin/users/${me.data.user.id}/block`, { blocked: true, reason: 'Teste de bloqueio' }, sa);
ok(r.status === 200, 'superadmin bloqueia lojista', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 } }, shop);
ok(r.status === 403 && r.data.error === 'account_blocked', 'lojista bloqueado não opera', r);
r = await call('GET', '/me', undefined, shop);
ok(r.status === 200 && r.data.profile.blocked_at, 'lojista bloqueado ainda vê o aviso de bloqueio', r);
r = await call('POST', '/auth/login', { email: 'loja@teste.dev', password: 'loja12345' });
ok(r.status === 403 && r.data.error === 'account_blocked', 'login de conta bloqueada é recusado', r);
r = await call('GET', '/admin/audit', undefined, sa);
ok(r.data.logs?.some((l) => l.action === 'admin.block' && l.actor_name === 'Super Admin'), 'auditoria registra quem bloqueou', r.data.logs?.slice(0, 3));

// ---- substituir arquivos do cadastro (admin revisa e troca)
r = await call('POST', '/auth/signup', { email: 'moto@teste.dev', password: 'moto12345', metadata: { role: 'courier', full_name: 'Mario Motoboy' } });
ok(r.status === 201, 'motoboy se cadastra', r);
const motoId = r.data.user.id;
const docForm = () => { const f = new FormData(); f.append('file', new Blob([png], { type: 'image/png' }), 'cnh.png'); return f; };
r = await call('POST', `/admin/couriers/${motoId}/documents/cnh/replace`, undefined, shop, docForm());
ok(r.status === 403, 'quem não é da equipe não substitui documento', r);
r = await call('POST', `/admin/couriers/${motoId}/documents/cnh/replace`, undefined, ops, docForm());
ok(r.status === 200 && r.data.path?.startsWith(motoId + '/'), 'equipe com área motoboys substitui a CNH', r);
const firstCnh = r.data.path;
r = await call('POST', `/admin/couriers/${motoId}/documents/cnh/replace`, undefined, sa, docForm());
ok(r.status === 200 && r.data.path !== firstCnh, 'segunda troca gera arquivo novo', r);
r = await call('GET', `/admin/couriers/${motoId}/documents`, undefined, sa);
ok(r.data.documents?.filter((d) => d.doc_type === 'cnh').length === 1, 'só a CNH atual fica no cadastro', r);
r = await call('POST', `/admin/merchants/${me.data.user.id}/logo/replace`, undefined, ops, docForm());
ok(r.status === 403, 'operador sem área lojistas não substitui logo', r);
r = await call('POST', `/admin/merchants/${me.data.user.id}/logo/replace`, undefined, sa, docForm());
ok(r.status === 200 && r.data.path, 'superadmin substitui a logo do lojista', r);
r = await call('POST', `/admin/merchants/${me.data.user.id}/documents/cnpj/replace`, undefined, ops, docForm());
ok(r.status === 403, 'operador sem área lojistas não substitui documento da loja', r);
r = await call('POST', `/admin/merchants/${me.data.user.id}/documents/cnpj/replace`, undefined, sa, docForm());
ok(r.status === 200 && r.data.path, 'superadmin substitui documento da loja', r);
r = await call('GET', `/admin/merchants/${me.data.user.id}/documents`, undefined, sa);
ok(r.data.documents?.some((d) => d.doc_type === 'cnpj' && d.mime), 'documentos da loja vêm com tipo para a galeria', r);
r = await call('GET', '/admin/audit', undefined, sa);
ok(r.data.logs?.some((l) => l.action === 'admin.replace_document') && r.data.logs?.some((l) => l.action === 'admin.replace_logo'),
  'auditoria registra as substituições de arquivo', r.data.logs?.slice(0, 3));

// ---- dinâmica (Super Admin) + rota com paradas + sem código
r = await call('GET', '/admin/dynamics', undefined, ops);
ok(r.status === 403, 'equipe não acessa a dinâmica', r);
r = await call('GET', '/admin/dynamics', undefined, sa);
ok(r.status === 200 && r.data.dynamics.offer_ttl_s === 20 && r.data.pricing.base_fare_cents === 800, 'superadmin vê a dinâmica atual', r);
ok(!('settlement_hours' in r.data.dynamics), 'dinâmica sem prazo de liberação do ganho', r.data.dynamics);
r = await call('GET', '/admin/settings', undefined, sa);
ok(r.status === 200 && !r.data.settings.some((x) => ['settlement_hours','code_ttl_minutes','code_max_attempts','code_max_sends'].includes(x.key)), 'configurações sem prazo de ganho nem código de entrega', r.data.settings);
r = await call('POST', `/admin/users/${me.data.user.id}/block`, { blocked: false, reason: 'Teste de rota' }, sa);
ok(r.status === 200, 'superadmin desbloqueia o lojista para o teste de rota', r);
const shop2 = shop;
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 }, stops: [{ lat: -12.58, lng: -55.73 }] }, shop2);
ok(r.status === 200 && r.data.quote.stops_count === 2 && r.data.quote.distance_m > 0, 'cotação de rota com 2 paradas ordenadas', r);
const routeQuote = r.data.quote;
const beforeTotal = routeQuote.total_cents;
r = await call('PUT', '/admin/dynamics', { dynamics: { offer_ttl_s: 45 }, pricing: { base_fare_cents: 1000, included_distance_m: 2000, per_km_cents: 100, tier1_km: 14, tier1_per_km_cents: 100, tier2_per_km_cents: 150, platform_fee_bps: 1500 } }, sa);
ok(r.status === 200, 'superadmin altera a dinâmica', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 }, stops: [{ lat: -12.58, lng: -55.73 }] }, shop2);
ok(r.status === 200 && r.data.quote.total_cents === beforeTotal + 200, 'dinâmica muda a cotação na hora (+R$ 2,00 da tarifa mínima)', r);
r = await call('GET', '/admin/dynamics', undefined, sa);
ok(r.data.dynamics.offer_ttl_s === 45 && r.data.pricing.base_fare_cents === 1000, 'dinâmica salva no banco', r);

// ---- zonas de dinâmica desenhadas no mapa
r = await call('POST', '/admin/zones', { name: 'Centro', kind: 'circle', center_lat: -12.545, center_lng: -55.711, radius_m: 2000, multiplier_bps: 20000 }, ops);
ok(r.status === 403, 'equipe (não superadmin) não desenha zona', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const zoneBaseTotal = r.data.quote.total_cents;
ok(!r.data.quote.zone_name, 'sem zona, cotação usa a dinâmica geral', r.data.quote);
r = await call('POST', '/admin/zones', { name: 'Centro', kind: 'circle', center_lat: -12.545, center_lng: -55.711, radius_m: 2000, multiplier_bps: 20000, dispatch_radius_initial_m: 3000 }, sa);
ok(r.status === 201 && r.data.zone.id, 'superadmin desenha zona circular no mapa', r);
const zoneId = r.data.zone.id;
r = await call('GET', '/zones');
ok(r.data.zones?.some((z) => z.id === zoneId), 'zona ativa aparece para os mapas', r.data.zones);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
ok(r.data.quote.zone_name === 'Centro' && r.data.quote.total_cents === zoneBaseTotal * 2,
  'coleta dentro da zona paga o multiplicador da zona (2x)', r.data.quote);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.65, lng: -55.85 }, dropoff: { lat: -12.66, lng: -55.86 } }, shop2);
ok(!r.data.quote.zone_name, 'coleta fora da zona volta à dinâmica geral', r.data.quote);
r = await call('PUT', `/admin/zones/${zoneId}`, { name: 'Centro', kind: 'polygon', polygon: [
  { lat: -12.53, lng: -55.70 }, { lat: -12.53, lng: -55.72 }, { lat: -12.56, lng: -55.72 }, { lat: -12.56, lng: -55.70 }],
  multiplier_bps: 15000 }, sa);
ok(r.status === 200 && r.data.zone.kind === 'polygon', 'zona pode ser editada para polígono desenhado', r);
r = await call('DELETE', `/admin/zones/${zoneId}`, undefined, sa);
ok(r.status === 200, 'superadmin apaga a zona', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
ok(!r.data.quote.zone_name && r.data.quote.total_cents === zoneBaseTotal, 'sem a zona, preço volta ao geral', r.data.quote);
await call('POST', `/admin/merchants/${me.data.user.id}/credits`, { amount_cents: 10000, description: 'Créditos rota' }, sa);
r = await call('POST', '/deliveries', {
  quote_id: routeQuote.id,
  pickup: { name: 'Mercado Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente Um', phone: '66999990001' },
  dropoff: { address: 'Rua A', number: '10', district: 'Centro' },
  package: { category: 'food', size: 'small' },
  payment_method: 'app_credits',
  stops: [
    { recipient_name: 'Cliente Um', recipient_phone: '66999990001', address: 'Rua A', number: '10', district: 'Centro', lat: -12.56, lng: -55.72 },
    { recipient_name: 'Cliente Dois', recipient_phone: '66999990002', address: 'Rua B', number: '20', district: 'Centro', lat: -12.58, lng: -55.73 },
  ],
}, shop2);
ok(r.status === 201 && r.data.delivery_id, 'chamada com rota de 2 paradas criada sem código', r);
const routeDeliveryId = r.data.delivery_id;
r = await call('GET', `/deliveries/${routeDeliveryId}`, undefined, shop2);
ok(r.data.stops?.length === 2 && r.data.stops[0].seq === 1 && r.data.stops[1].recipient_name === 'Cliente Dois',
  'paradas 01 e 02 gravadas na ordem', r.data.stops);
ok(r.data.delivery.proof_method === 'none', 'entrega nasce sem exigência de código', r.data.delivery?.proof_method);


// ---- créditos do app + localização + Pix CPF + terceiro ciente
const shopId = me.data.user.id;
r = await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: 10000 }, ops);
ok(r.status === 403, 'equipe (não superadmin) não adiciona créditos', r);
r = await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: 10000, description: 'Recarga teste' }, sa);
ok(r.status === 200 && r.data.balance_cents === 20000, 'superadmin adiciona R$ 100 em créditos', r);
r = await call('GET', '/merchant/credits', undefined, shop2);
ok(r.data.balance_cents === 20000 && r.data.transactions.length >= 2, 'lojista vê saldo e extrato de créditos', r);
const deliveryBody = (quoteId, method) => ({
  quote_id: quoteId,
  pickup: { name: 'Padaria Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente Credito', phone: '66999990003' },
  dropoff: { address: 'Rua C', number: '30', district: 'Centro' },
  package: { category: 'food', size: 'small' },
  payment_method: method,
});
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const creditQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(creditQuote.id, 'pix'), shop2);
ok(r.status === 400, 'corrida com Pix avulso é recusada (só créditos do app)', r);
r = await call('POST', '/deliveries', deliveryBody(creditQuote.id, 'app_credits'), shop2);
ok(r.status === 201 && r.data.delivery_id && r.data.credit_balance_cents === 20000 - routeQuote.total_cents - creditQuote.total_cents,
  'lojista chama pagando com créditos e o saldo debita', r);
const creditDeliveryId = r.data.delivery_id;
r = await call('POST', `/deliveries/${creditDeliveryId}/cancel`, { reason: 'Teste de estorno' }, shop2);
ok(r.status === 200 && r.data.refund === 'credits', 'cancelar antes da coleta devolve o crédito', r);
r = await call('GET', '/merchant/credits', undefined, shop2);
ok(r.data.balance_cents === 20000, 'saldo volta ao valor cheio após o estorno', r);
r = await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: -19900 }, sa);
ok(r.status === 200 && r.data.balance_cents === 100, 'superadmin remove créditos', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 } }, shop2);
const poorQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(poorQuote.id, 'app_credits'), shop2);
ok(r.status === 422 && r.data.error === 'insufficient_credits', 'saldo insuficiente recusa a chamada com mensagem clara', r);

// motoboy: Pix só CPF do cadastro; aprovado não edita, solicita; localização parado
r = await call('POST', '/auth/signup', { email: 'moto2@teste.dev', password: 'moto12345',
  metadata: { role: 'courier', full_name: 'Joao Entregador', cpf: '52998224725' } });
ok(r.status === 201, 'motoboy com CPF se cadastra', r);
const moto2 = r.data.access_token; const moto2Id = r.data.user.id;
r = await call('PUT', '/courier/me/payout-info', { key_type: 'email', key: 'moto2@teste.dev', holder: 'Joao Entregador' }, moto2);
ok(r.status === 422, 'chave Pix que não é CPF é recusada no cadastro', r);
r = await call('PUT', '/courier/me/payout-info', { key_type: 'cpf', key: '11144477735', holder: 'Joao Entregador' }, moto2);
ok(r.status === 422, 'CPF diferente do cadastro é recusado', r);
r = await call('PUT', '/courier/me/payout-info', { key_type: 'cpf', key: '529.982.247-25', holder: 'Outra Pessoa' }, moto2);
ok(r.status === 422, 'titular diferente do cadastro é recusado', r);
r = await call('PUT', '/courier/me/payout-info', { key_type: 'cpf', key: '529.982.247-25', holder: 'Joao Entregador' }, moto2);
ok(r.status === 200, 'Pix CPF igual ao cadastro, no mesmo nome, é aceito', r);
r = await call('POST', '/courier/me/location', { lat: -12.546, lng: -55.712, accuracy: null, heading: null, speed: null }, moto2);
ok(r.status === 200, 'localização parado (heading/speed nulos) é aceita', r);
r = await call('POST', '/courier/me/pix-change-request', { message: 'Preciso trocar minha chave Pix' }, moto2);
ok(r.status === 200 && r.data.request.status === 'pending', 'motoboy solicita alteração do Pix ao admin', r);
r = await call('GET', `/admin/couriers/${moto2Id}/pix`, undefined, sa);
ok(r.data.requests?.some((x) => x.status === 'pending'), 'solicitação chega para o admin', r);
r = await call('PUT', `/admin/couriers/${moto2Id}/pix`, { key: '11144477735', holder: 'Joao Entregador' }, ops);
ok(r.status === 403, 'equipe (não superadmin) não altera o Pix do motoboy', r);
r = await call('PUT', `/admin/couriers/${moto2Id}/pix`, { key: '52998224725', holder: 'Joao Entregador' }, sa);
ok(r.status === 200, 'superadmin altera/confirma o Pix CPF do motoboy', r);
r = await call('GET', `/admin/couriers/${moto2Id}/pix`, undefined, sa);
ok(!r.data.requests?.some((x) => x.status === 'pending'), 'solicitação é encerrada ao salvar o Pix', r);

// ---- oferta mostra destino e paradas antes do aceite (sem telefone do cliente)
r = await call('POST', `/admin/couriers/${moto2Id}/documents/cnh/replace`, undefined, sa, docForm());
ok(r.status === 200, 'CNH válida registrada para o motoboy ficar online', r);
r = await call('POST', `/admin/couriers/${moto2Id}/decision`, { status: 'approved' }, sa);
ok(r.status === 200, 'superadmin aprova o motoboy para receber ofertas', r);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto2);
ok(r.status === 200, 'motoboy fica online perto da coleta', r);
r = await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: 10000 }, sa);
ok(r.status === 200, 'superadmin recarrega créditos para as chamadas da oferta', r);
// direta primeiro (dispatch mantém uma oferta ativa por motoboy), recusa, depois a com paradas
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const directQuote = r.data.quote;
r = await call('POST', '/deliveries', {
  quote_id: directQuote.id,
  pickup: { name: 'Mercado Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente Direto', phone: '66999990004' },
  dropoff: { address: 'Rua D', number: '40', district: 'Centro', city: 'Sorriso', state: 'MT' },
  package: { category: 'food', size: 'small' },
  payment_method: 'app_credits',
}, shop2);
ok(r.status === 201 && r.data.delivery_id, 'chamada direta (sem paradas) entra em busca', r);
const directDeliveryId = r.data.delivery_id;
r = await call('GET', '/courier/offers', undefined, moto2);
const directOffer = r.data.offers?.find((o) => o.stops_count === 1);
ok(!!directOffer && directOffer.dropoff_address === 'Rua D' && directOffer.dropoff_city === 'Sorriso'
  && Array.isArray(directOffer.stops) && directOffer.stops.length === 0,
  'oferta direta mostra o destino e nenhuma parada', r.data.offers);
ok(!JSON.stringify(r.data.offers ?? []).includes('6699999000'),
  'oferta não expõe telefone do cliente antes do aceite', r.data.offers);
r = await call('POST', `/courier/offers/${directOffer.offer_id}/reject`, undefined, moto2);
ok(r.status === 200, 'motoboy recusa a oferta direta', r);
// encerra a direta para ela não ocupar a segunda motoboy na disputa abaixo
r = await call('POST', `/deliveries/${directDeliveryId}/cancel`, { reason: 'Fim do teste da oferta direta' }, shop2);
ok(r.status === 200, 'lojista cancela a chamada direta recusada', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 }, stops: [{ lat: -12.58, lng: -55.73 }] }, shop2);
const offerQuote = r.data.quote;
r = await call('POST', '/deliveries', {
  quote_id: offerQuote.id,
  pickup: { name: 'Mercado Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente Um', phone: '66999990001' },
  dropoff: { address: 'Rua A', number: '10', district: 'Centro', city: 'Sorriso', state: 'MT' },
  package: { category: 'food', size: 'small' },
  payment_method: 'app_credits',
  stops: [
    { recipient_name: 'Cliente Um', recipient_phone: '66999990001', address: 'Rua A', number: '10', district: 'Centro', city: 'Sorriso', state: 'MT', lat: -12.56, lng: -55.72 },
    { recipient_name: 'Cliente Dois', recipient_phone: '66999990002', address: 'Rua B', number: '20', district: 'Jardim Tropical', city: 'Sorriso', state: 'MT', lat: -12.58, lng: -55.73 },
  ],
}, shop2);
ok(r.status === 201 && r.data.delivery_id, 'chamada com paradas paga em créditos entra em busca', r);
let multiOffer = null;
for (let i = 0; i < 15 && !multiOffer; i++) {
  r = await call('GET', '/courier/offers', undefined, moto2);
  multiOffer = r.data.offers?.find((o) => o.stops_count === 2);
  if (!multiOffer) await new Promise((res) => setTimeout(res, 1000));
}
ok(!!multiOffer && multiOffer.dropoff_address === 'Rua A' && multiOffer.stops?.length === 2
  && multiOffer.stops[0].seq === 1 && multiOffer.stops[1].address === 'Rua B' && multiOffer.stops[1].district === 'Jardim Tropical',
  'oferta com paradas mostra destino e paradas 01/02 na ordem', r.data.offers);
ok(!JSON.stringify(r.data.offers ?? []).includes('6699999000'),
  'oferta com paradas também não expõe telefone antes do aceite', r.data.offers);

// ---- aceite exclusivo: dois motoboys, só um leva; o outro é avisado
r = await call('POST', '/auth/signup', { email: 'moto3@teste.dev', password: 'moto12345',
  metadata: { role: 'courier', full_name: 'Maria Entregadora', cpf: '11144477735' } });
ok(r.status === 201, 'segunda motoboy se cadastra para disputar a corrida', r);
const moto3 = r.data.access_token; const moto3Id = r.data.user.id;
await call('PUT', '/courier/me/payout-info', { key_type: 'cpf', key: '11144477735', holder: 'Maria Entregadora' }, moto3);
await call('POST', `/admin/couriers/${moto3Id}/documents/cnh/replace`, undefined, sa, docForm());
await call('POST', `/admin/couriers/${moto3Id}/decision`, { status: 'approved' }, sa);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto3);
ok(r.status === 200, 'segunda motoboy fica online', r);
let rivalOffer = null;
for (let i = 0; i < 15 && !rivalOffer; i++) {
  r = await call('GET', '/courier/offers', undefined, moto3);
  rivalOffer = r.data.offers?.find((o) => o.delivery_id === multiOffer.delivery_id);
  if (!rivalOffer) await new Promise((res) => setTimeout(res, 1000));
}
ok(!!rivalOffer, 'a mesma corrida é ofertada aos dois motoboys', r.data.offers);
r = await call('POST', `/courier/offers/${multiOffer.offer_id}/accept`, undefined, moto2);
ok(r.status === 200 && r.data.delivery_id === multiOffer.delivery_id, 'primeiro motoboy aceita e leva a corrida', r);
r = await call('POST', `/courier/offers/${rivalOffer.offer_id}/accept`, undefined, moto3);
ok(r.status === 409 && r.data.error === 'already_taken',
  'quem tenta depois recebe already_taken (Outro entregador já aceitou esta entrega)', r);
r = await call('GET', '/courier/offers', undefined, moto3);
ok(!r.data.offers?.some((o) => o.delivery_id === multiOffer.delivery_id),
  'oferta some para quem perdeu a corrida', r.data.offers);
r = await call('GET', `/deliveries/${multiOffer.delivery_id}`, undefined, moto3);
ok(r.status === 404, 'quem perdeu não vê os dados da entrega/cliente', r);
r = await call('GET', `/deliveries/${multiOffer.delivery_id}`, undefined, moto2);
ok(r.status === 200 && r.data.delivery?.courier_id === moto2Id,
  'quem aceitou vê a entrega como sua', r.data.delivery?.status);

// ---- chamada só toca para quem está DISPONÍVEL (ocupado/offline não recebem)
r = await call('POST', '/courier/me/online', { online: false }, moto3);
ok(r.status === 200, 'segunda motoboy fica offline', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const busyQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(busyQuote.id, 'app_credits'), shop2);
ok(r.status === 201, 'nova chamada criada com um ocupado e um offline por perto', r);
const busyDeliveryId = r.data.delivery_id;
await new Promise((res) => setTimeout(res, 7000)); // tick do dispatch (5s)
r = await call('GET', '/courier/offers', undefined, moto2);
ok(!r.data.offers?.some((o) => o.delivery_id === busyDeliveryId),
  'motoboy OCUPADO (em entrega) não recebe a chamada', r.data.offers);
r = await call('GET', '/courier/offers', undefined, moto3);
ok(!r.data.offers?.some((o) => o.delivery_id === busyDeliveryId),
  'motoboy OFFLINE não recebe a chamada', r.data.offers);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto3);
let availOffer = null;
for (let i = 0; i < 15 && !availOffer; i++) {
  r = await call('GET', '/courier/offers', undefined, moto3);
  availOffer = r.data.offers?.find((o) => o.delivery_id === busyDeliveryId);
  if (!availOffer) await new Promise((res) => setTimeout(res, 1000));
}
ok(!!availOffer, 'ao ficar DISPONÍVEL, a chamada toca para ela', r.data.offers);
r = await call('POST', `/deliveries/${busyDeliveryId}/cancel`, { reason: 'Fim do teste de disponibilidade' }, shop2);
ok(r.status === 200, 'chamada do teste cancelada com estorno', r);


// ---- monetização etapa 1: assinatura, bloqueio e notificações
// Padrão: modelo atual (comissão) preservado, novo modelo pronto p/ ativar.
r = await call('GET', '/monetization/public');
ok(r.data.model === 'commission' && r.data.subscription?.enabled === false
  && r.data.subscription?.price_cents === 9990 && r.data.subscription?.trial_enabled === true
  && r.data.subscription?.trial_days === 30,
  'público: modelo comissão vigente, mensalidade R$ 99,90 pronta (desligada), grátis padrão 30 dias', r.data);
r = await call('GET', '/pricing');
ok(r.data.pricing?.platform_fee_bps === 1500 && r.data.courier_subscription?.enabled === false,
  '/pricing preserva a comissão atual de 15% (sem zeramento forçado)', r.data.pricing);
r = await call('GET', '/admin/monetization/config', undefined, ops);
ok(r.status === 403, 'equipe (não superadmin) não vê a configuração de monetização', r);
r = await call('GET', '/admin/monetization/config', undefined, sa);
ok(r.data.model === 'commission' && r.data.toggles?.commission === true
  && r.data.toggles?.subscriptions === false && r.data.commission_bps === 1500
  && r.data.has_previous === false,
  'config admin: comissão ligada, mensalidade desligada, sem versão anterior', r.data);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 } }, shop2);
ok(r.data.quote.platform_fee_cents === Math.floor((r.data.quote.total_cents * 1500 + 5000) / 10000)
  && r.data.quote.courier_payout_cents === r.data.quote.total_cents - r.data.quote.platform_fee_cents,
  'modelo comissão: cotação retém 15% e o entregador recebe 85%', r.data.quote);
r = await call('GET', '/courier/me/subscription', undefined, moto2);
ok(r.data.required === false && r.data.blocked === false && r.data.price_cents === 9990
  && Array.isArray(r.data.payments),
  'antes da ativação, assinatura não é exigida de ninguém', r.data);
r = await call('POST', '/courier/me/subscription/pay', { method: 'pix' }, moto2);
ok(r.status === 409 && r.data.error === 'subscription_not_required',
  'pagar mensalidade com modelo comissão é recusado (nada cobrado)', r);

// Ativação deliberada do modelo GO pelo Super Admin.
r = await call('PUT', '/admin/monetization/config', { model: 'go', reason: 'Ativação do modelo GO (teste)' }, sa);
ok(r.status === 200 && r.data.model === 'go' && r.data.toggles?.subscriptions === true
  && r.data.toggles?.commission === false && r.data.toggles?.recharge_fee === true
  && r.data.activated_couriers >= 2,
  'ativar GO: mensalidade + taxa de recarga, zero comissão; já aprovados ganham o grátis', r.data);
r = await call('GET', '/monetization/public');
ok(r.data.model === 'go' && r.data.subscription?.enabled === true && r.data.commission_bps === 0,
  'público reflete o modelo GO ativo', r.data);
r = await call('GET', '/courier/me/subscription', undefined, moto2);
const subTrial = r.data;
ok(subTrial.status === 'trial' && subTrial.trial === true && subTrial.blocked === false
  && subTrial.days_remaining >= 29 && subTrial.days_remaining <= 30
  && new Date(subTrial.trial_ends_at) > new Date(Date.now() + 29 * 86400e3),
  'já aprovado ganha o período grátis na ativação, sem retroativo', subTrial);
r = await call('GET', '/notifications', undefined, moto2);
ok((r.data.notifications ?? []).filter((n) => n.type === 'subscription_trial_started').length === 1,
  'notificação de início do período grátis (uma vez)', r.data.notifications?.map((n) => n.type));
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 } }, shop2);
ok(r.data.quote.platform_fee_cents === 0 && r.data.quote.courier_payout_cents === r.data.quote.total_cents,
  'modelo GO: cotação com 100% do frete para o entregador', r.data.quote);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto3);
ok(r.status === 200, 'no período grátis o entregador fica online', r);
await call('POST', '/courier/me/online', { online: false }, moto3);

// Período grátis configurável: 7 dias para o próximo aprovado.
r = await call('PUT', '/admin/monetization/config', { trial_days: 7, reason: 'Grátis de 7 dias (teste)' }, sa);
ok(r.status === 200 && r.data.trial_days === 7, 'admin configura o período grátis (7 dias)', r.data);
r = await call('PUT', '/admin/monetization/config', { trial_days: 0 }, sa);
ok(r.status === 400, 'período grátis de 0 dias é recusado (mínimo 1)', r);
r = await call('POST', '/auth/signup', { email: 'moto5@teste.dev', password: 'moto12345',
  metadata: { role: 'courier', full_name: 'Rui Entregador', cpf: '12345678909' } });
ok(r.status === 201, 'novo entregador se cadastra (grátis)', r);
const moto5 = r.data.access_token; const moto5Id = r.data.user.id;
r = await call('GET', '/courier/me/subscription', undefined, moto5);
ok(r.data.status === 'pending_approval' && r.data.blocked === false,
  'antes da aprovação não cria assinatura nem consome o grátis', r.data);
await call('PUT', '/courier/me/payout-info', { key_type: 'cpf', key: '12345678909', holder: 'Rui Entregador' }, moto5);
await call('POST', `/admin/couriers/${moto5Id}/documents/cnh/replace`, undefined, sa, docForm());
await call('POST', `/admin/couriers/${moto5Id}/decision`, { status: 'approved' }, sa);
r = await call('GET', '/courier/me/subscription', undefined, moto5);
ok(r.data.status === 'trial' && r.data.days_remaining >= 6 && r.data.days_remaining <= 7,
  'aprovado ganha exatamente os 7 dias configurados', r.data);
await call('PUT', '/admin/monetization/config', { trial_days: 30, reason: 'Volta ao padrão de 30 dias' }, sa);

// Pagamento da mensalidade via Pix (gateway de teste) + webhook.
r = await call('POST', '/courier/me/subscription/pay', { method: 'pix' }, moto2);
ok(r.status === 200 && r.data.status === 'pending' && r.data.amount_cents === 9990
  && r.data.pix_copy_paste && r.data.provider_payment_id,
  'cobrança Pix da mensalidade criada pendente (sem creditar antes da confirmação)', r.data);
const subPay = r.data;
r = await webhook('PAYMENT_CONFIRMED', { id: subPay.provider_payment_id, value: 99.90, netValue: 98.91, transactionReceiptUrl: 'https://teste.local/recibo' });
ok(r.status === 200 && r.data.ok === true, 'webhook confirma o pagamento da mensalidade', r);
r = await call('GET', '/courier/me/subscription', undefined, moto2);
ok(r.data.status === 'active' && r.data.blocked === false
  && new Date(r.data.next_due_at) > new Date(subTrial.trial_ends_at)
  && r.data.payments?.filter((p) => p.status === 'confirmed').length === 1
  && r.data.payments?.[0]?.receipt_url === 'https://teste.local/recibo',
  'pagamento confirmado estende o período sem perder o grátis', r.data);
r = await webhook('PAYMENT_CONFIRMED', { id: subPay.provider_payment_id, value: 99.90, netValue: 98.91 });
ok(r.status === 200, 'webhook duplicado é aceito sem duplicar', r);
r = await call('GET', '/courier/me/subscription', undefined, moto2);
ok(r.data.payments?.filter((p) => p.status === 'confirmed').length === 1,
  'webhook duplicado não estende o período duas vezes', r.data.payments);
r = await call('GET', '/notifications', undefined, moto2);
ok((r.data.notifications ?? []).filter((n) => n.type.startsWith('subscription_')
  && n.type.includes('payment') || n.type === 'subscription_renewed').length === 1,
  'notificação de pagamento aprovado/renovação sem duplicar',
  r.data.notifications?.map((n) => n.type));
r = await call('POST', '/courier/me/subscription/cancel-auto-renew', {}, moto2);
ok(r.status === 200 && r.data.auto_renew === false && r.data.blocked === false,
  'cancelar renovação automática mantém o período vigente', r.data);

// Sem período grátis: aprovado nasce aguardando pagamento e bloqueado.
await call('PUT', '/admin/monetization/config', { trial_enabled: false, reason: 'Sem grátis (teste)' }, sa);
r = await call('POST', '/auth/signup', { email: 'moto4@teste.dev', password: 'moto12345',
  metadata: { role: 'courier', full_name: 'Paulo Entregador', cpf: '39053344705' } });
ok(r.status === 201, 'entregador se cadastra com grátis desligado', r);
const moto4 = r.data.access_token; const moto4Id = r.data.user.id;
await call('PUT', '/courier/me/payout-info', { key_type: 'cpf', key: '39053344705', holder: 'Paulo Entregador' }, moto4);
await call('POST', `/admin/couriers/${moto4Id}/documents/cnh/replace`, undefined, sa, docForm());
await call('POST', `/admin/couriers/${moto4Id}/decision`, { status: 'approved' }, sa);
r = await call('GET', '/courier/me/subscription', undefined, moto4);
ok(r.data.status === 'awaiting_payment' && r.data.blocked === true && !!r.data.block_message,
  'sem grátis: aprovado aguarda pagamento e está bloqueado para chamados', r.data);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto4);
ok(r.status === 402 && r.data.error === 'subscription_expired',
  'bloqueado não fica online (402)', r);
r = await call('POST', '/courier/me/online', { online: false }, moto4);
ok(r.status === 200, 'ficar offline é sempre permitido', r);
r = await call('GET', '/courier/me/earnings', undefined, moto4);
ok(r.status === 200, 'bloqueado mantém acesso ao saldo/histórico', r);
// Pagamento recusado não desbloqueia; aprovado desbloqueia sozinho.
r = await call('POST', '/courier/me/subscription/pay', { method: 'credit_card' }, moto4);
const refusedPay = r.data;
ok(r.status === 200 && refusedPay.status === 'pending' && refusedPay.invoice_url,
  'cobrança de cartão criada pendente', refusedPay);
await webhook('PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', { id: refusedPay.provider_payment_id, value: 99.90 });
r = await call('GET', '/courier/me/subscription', undefined, moto4);
ok(r.data.blocked === true && r.data.payments?.some((p) => p.status === 'failed'),
  'pagamento recusado mantém o bloqueio', r.data);
r = await call('POST', '/courier/me/subscription/pay', { method: 'pix' }, moto4);
const okPay = r.data;
await webhook('PAYMENT_RECEIVED', { id: okPay.provider_payment_id, value: 99.90, netValue: 98.91 });
r = await call('GET', '/courier/me/subscription', undefined, moto4);
ok(r.data.status === 'active' && r.data.blocked === false && r.data.days_remaining >= 27,
  'pagamento aprovado desbloqueia automaticamente', r.data);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto4);
ok(r.status === 200, 'regularizado volta a ficar online', r);
await call('POST', '/courier/me/online', { online: false }, moto4);
await call('PUT', '/admin/monetization/config', { trial_enabled: true, reason: 'Grátis religado (teste)' }, sa);


// ---- monetização etapa 2: pacotes, recarga, reserva e processamento
r = await call('GET', '/monetization/public');
const pkgs = r.data.recharge?.packages ?? [];
const pkgBy = (name) => pkgs.find((p) => p.name === name);
ok(pkgs.length === 6
  && [[5000,500,4500],[10000,900,9100],[25000,2000,23000],[50000,3500,46500],[100000,6000,94000],[200000,10000,190000]]
    .every(([pay, fee, bal], i) => pkgs[i].amount_cents === pay && pkgs[i].fee_cents === fee
      && pkgs[i].credits_cents === bal && pkgs[i].total_cents === pay)
  && pkgBy('GO PRO')?.badge === 'RECOMENDADO'
  && pkgBy('GO ENTERPRISE')?.badge === 'MELHOR CUSTO-BENEFÍCIO',
  'pacotes taxa embutida: paga 50/100/250/500/1000/2000, saldo 45/91/230/465/940/1900', pkgs);
ok((r.data.recharge?.tiers ?? []).length === 6
  && r.data.recharge.tiers[0].min_cents === 2000 && r.data.recharge.tiers[0].fee_bps === 1000
  && r.data.recharge.tiers[5].min_cents === 200000 && r.data.recharge.tiers[5].max_cents === null
  && r.data.recharge.tiers[5].fee_bps === 500,
  'faixas personalizadas: 20-99,99 a 10% até 2000+ a 5%', r.data.recharge?.tiers);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
const opt0 = r.data;
ok(opt0.balance_cents > 0 && opt0.reserved_cents > 0
  && opt0.available_cents === opt0.balance_cents - opt0.reserved_cents && opt0.last_recharge === null,
  'opções do lojista: saldo, reservado (corrida em andamento) e disponível', opt0);
r = await call('POST', '/merchant/recharge', { credits_cents: 1999, method: 'pix' }, shop2);
ok(r.status === 422 && r.data.error === 'recharge_below_minimum',
  'personalizada abaixo do mínimo de R$ 20 é recusada', r);
// Expirada não credita
r = await call('POST', '/merchant/recharge', { amount_cents: 2000, method: 'pix' }, shop2);
ok(r.data.fee_bps === 1000 && r.data.fee_cents === 200 && r.data.credits_cents === 1800
  && r.data.amount_cents === 2000 && r.data.total_cents === 2000 && r.data.status === 'pending',
  'personalizada R$ 20: taxa 10% embutida, saldo R$ 18, paga só R$ 20', r.data);
await webhook('PAYMENT_OVERDUE', { id: r.data.provider_payment_id, value: 20 });
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === opt0.balance_cents, 'recarga expirada não credita', r.data);
// Pacote START paga 50/saldo 45: só credita após confirmação; duplicado não duplica
r = await call('POST', '/merchant/recharge', { package_id: pkgBy('GO START').id, method: 'pix' }, shop2);
const recStart = r.data;
ok(recStart.amount_cents === 5000 && recStart.credits_cents === 4500 && recStart.fee_cents === 500
  && recStart.total_cents === 5000 && recStart.status === 'pending' && recStart.pix_copy_paste,
  'recarga GO START pendente: paga R$ 50, taxa R$ 5 inclusa, saldo R$ 45', recStart);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === opt0.balance_cents, 'antes da confirmação nenhum crédito entra', r.data);
await webhook('PAYMENT_CONFIRMED', { id: recStart.provider_payment_id, value: 50, netValue: 49.01, transactionReceiptUrl: 'https://teste.local/recarga' });
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === opt0.balance_cents + 4500 && r.data.last_recharge?.status === 'confirmed',
  'confirmação credita só o saldo líquido R$ 45', r.data);
await webhook('PAYMENT_CONFIRMED', { id: recStart.provider_payment_id, value: 50, netValue: 49.01 });
r = await call('GET', '/merchant/recharge/history', undefined, shop2);
const histStart = (r.data.items ?? []).find((i) => i.id === recStart.recharge_id);
ok(histStart?.status === 'confirmed' && histStart.gateway_fee_cents === 99
  && histStart.net_revenue_cents === 401 && histStart.fee_bps === 1000,
  'histórico separa total/créditos/taxa/tarifa do gateway/receita líquida', histStart);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === opt0.balance_cents + 4500, 'webhook duplicado não credita duas vezes', r.data);
// Personalizada embutida: paga 500/saldo 465 (7%) e 2000/1900 (5%)
for (const [pay, fee, bal] of [[50000, 3500, 46500], [200000, 10000, 190000]]) {
  r = await call('POST', '/merchant/recharge', { amount_cents: pay, method: 'pix' }, shop2);
  ok(r.data.fee_cents === fee && r.data.credits_cents === bal && r.data.total_cents === pay,
    `personalizada paga ${pay / 100}: taxa ${fee / 100} inclusa, saldo ${bal / 100}`, r.data);
  await webhook('PAYMENT_RECEIVED', { id: r.data.provider_payment_id, value: pay / 100, netValue: pay / 100 });
}
// Limites de faixa
r = await call('POST', '/merchant/recharge', { credits_cents: 9999, method: 'pix' }, shop2);
ok(r.data.fee_bps === 1000 && r.data.fee_cents === 1000, 'faixa: R$ 99,99 paga 10%', r.data);
r = await call('POST', '/merchant/recharge', { credits_cents: 10000, method: 'pix' }, shop2);
ok(r.data.fee_bps === 900 && r.data.fee_cents === 900, 'faixa: R$ 100 paga 9%', r.data);
r = await call('POST', '/merchant/recharge', { credits_cents: 24999, method: 'pix' }, shop2);
ok(r.data.fee_bps === 900, 'faixa: R$ 249,99 paga 9%', r.data);
r = await call('POST', '/merchant/recharge', { credits_cents: 25000, method: 'pix' }, shop2);
ok(r.data.fee_bps === 800, 'faixa: R$ 250 paga 8%', r.data);
// Recusada não credita
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
const balBeforeRefused = r.data.balance_cents;
r = await call('POST', '/merchant/recharge', { package_id: pkgBy('GO BASIC').id, method: 'credit_card' }, shop2);
await webhook('PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', { id: r.data.provider_payment_id, value: 100 });
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === balBeforeRefused && r.data.last_recharge?.status === 'failed',
  'recarga recusada não credita', r.data.last_recharge);
// Estorno e chargeback retiram os créditos
for (const [event, status] of [['PAYMENT_REFUNDED', 'refunded'], ['PAYMENT_CHARGEBACK_REQUESTED', 'chargeback']]) {
  r = await call('POST', '/merchant/recharge', { credits_cents: 2000, method: 'pix' }, shop2);
  const rec = r.data;
  await webhook('PAYMENT_CONFIRMED', { id: rec.provider_payment_id, value: 20, netValue: 20 });
  r = await call('GET', '/merchant/recharge/options', undefined, shop2);
  const balCredited = r.data.balance_cents;
  await webhook(event, { id: rec.provider_payment_id, value: 20 });
  r = await call('GET', '/merchant/recharge/options', undefined, shop2);
  ok(r.data.balance_cents === balCredited - 1800 && r.data.last_recharge?.status === status,
    `${status}: créditos retirados do saldo`, r.data.last_recharge);
}
// Taxa especial por lojista
r = await call('PUT', `/admin/monetization/merchants/${shopId}/fee`, { fee_bps: 300, reason: 'Taxa especial (teste)' }, sa);
ok(r.status === 200, 'admin define taxa especial do lojista', r);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.special_fee_bps === 300 && r.data.packages.every((p) => p.fee_bps === 300),
  'taxa especial vale nos pacotes do lojista', r.data.special_fee_bps);
r = await call('POST', '/merchant/recharge', { credits_cents: 10000, method: 'pix' }, shop2);
ok(r.data.fee_bps === 300 && r.data.fee_cents === 300, 'taxa especial vale na personalizada', r.data);
await call('PUT', `/admin/monetization/merchants/${shopId}/fee`, { fee_bps: null }, sa);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.special_fee_bps === null, 'taxa especial removida volta ao padrão', r.data.special_fee_bps);
// Cupom sobre a taxa (toggle)
await call('PUT', '/admin/monetization/config', { coupons_enabled: true, reason: 'Cupons (teste)' }, sa);
r = await call('POST', '/admin/monetization/coupons', { code: 'GO10', discount_bps: 1000, max_uses: 5 }, sa);
ok(r.status === 201, 'admin cria cupom de 10% sobre a taxa', r.data);
r = await call('POST', '/merchant/recharge', { credits_cents: 10000, method: 'pix', coupon_code: 'GO10' }, shop2);
ok(r.data.fee_cents === 810 && r.data.discount_cents === 90 && r.data.credits_cents === 9190
  && r.data.total_cents === 10000,
  'cupom desconta a taxa embutida e vira saldo (paga 100, saldo 91,90)', r.data);
await webhook('PAYMENT_CONFIRMED', { id: r.data.provider_payment_id, value: 100, netValue: 100 });
await call('PUT', '/admin/monetization/config', { coupons_enabled: false, reason: 'Cupons desligados' }, sa);
r = await call('POST', '/merchant/recharge', { credits_cents: 10000, method: 'pix', coupon_code: 'GO10' }, shop2);
ok(r.status === 422 && r.data.error === 'coupons_disabled', 'cupom com toggle desligado é recusado', r);
// CRUD de pacotes e faixas
r = await call('POST', '/admin/monetization/packages',
  { name: 'GO TESTE', credits_cents: 30000, fee_bps: 750, badge: 'Novo', sort: 7 }, sa);
ok(r.status === 201 && r.data.id, 'admin cria pacote', r.data);
const tempPkgId = r.data.id;
r = await call('PUT', `/admin/monetization/packages/${tempPkgId}`,
  { name: 'GO TESTE', credits_cents: 30000, fee_bps: 700, badge: null, sort: 7 }, sa);
ok(r.status === 200 && r.data.fee_bps === 700, 'admin edita a taxa do pacote', r.data);
r = await call('DELETE', `/admin/monetization/packages/${tempPkgId}`, undefined, sa);
ok(r.status === 200 && r.data.archived === true, 'admin arquiva o pacote', r.data);
r = await call('GET', '/monetization/public');
ok(!(r.data.recharge?.packages ?? []).some((p) => p.id === tempPkgId),
  'pacote arquivado some da vitrine', r.data.recharge?.packages?.length);
r = await call('PUT', '/admin/monetization/tiers',
  { tiers: [{ min_cents: 2000, max_cents: 10000, fee_bps: 1000 }, { min_cents: 5000, max_cents: null, fee_bps: 500 }] }, sa);
ok(r.status === 400, 'faixas sobrepostas são recusadas', r);
r = await call('GET', '/admin/monetization/tiers', undefined, sa);
ok((r.data.tiers ?? []).length === 6, 'faixas originais preservadas após recusa', r.data.tiers);
// Admin › Planos: taxa de 100% e pacote ativo duplicado são recusados
r = await call('POST', '/admin/monetization/packages',
  { name: 'GO TAXA TOTAL', credits_cents: 30000, fee_bps: 10000, sort: 8 }, sa);
ok(r.status === 400, 'pacote com taxa de 100% é recusado', r);
r = await call('POST', '/admin/monetization/packages',
  { name: 'GO DUPLICADO', credits_cents: 5000, fee_bps: 500, sort: 8 }, sa);
ok(r.status === 409 && r.data.error === 'package_duplicate',
  'pacote ativo com valor duplicado (R$ 50 do GO START) é recusado', r);
r = await call('PUT', '/admin/monetization/tiers',
  { tiers: [{ min_cents: 2000, max_cents: null, fee_bps: 10000 }] }, sa);
ok(r.status === 400, 'faixa com taxa de 100% é recusada', r);

// Reserva: criar reserva, cancelar libera, concluir debita (100% entregador)
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
const optBefore = r.data;
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const reserveQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(reserveQuote.id, 'app_credits'), shop2);
ok(r.status === 201 && r.data.reserved_cents === optBefore.reserved_cents + reserveQuote.total_cents
  && r.data.total_balance_cents === optBefore.balance_cents
  && r.data.available_cents === optBefore.available_cents - reserveQuote.total_cents,
  'chamada com créditos RESERVA o valor (saldo total igual, disponível cai)', r.data);
const reserveDeliveryId = r.data.delivery_id;
r = await call('POST', `/deliveries/${reserveDeliveryId}/cancel`, { reason: 'Teste de liberação' }, shop2);
ok(r.status === 200 && r.data.refund === 'credits', 'cancelar sem cobrança libera a reserva', r);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === optBefore.balance_cents && r.data.reserved_cents === optBefore.reserved_cents,
  'reserva liberada: saldo e reservado voltam ao anterior', r.data);
// Conclusão debita definitivo e paga 100% ao entregador (modelo GO)
await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto3);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const doneQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(doneQuote.id, 'app_credits'), shop2);
const doneDeliveryId = r.data.delivery_id;
let doneOffer = null;
for (let i = 0; i < 15 && !doneOffer; i++) {
  r = await call('GET', '/courier/offers', undefined, moto3);
  doneOffer = r.data.offers?.find((o) => o.delivery_id === doneDeliveryId);
  if (!doneOffer) await new Promise((res) => setTimeout(res, 1000));
}
ok(!!doneOffer && doneOffer.payout_cents === doneQuote.total_cents,
  'oferta no modelo GO paga 100% do frete', doneOffer);
await call('POST', `/courier/offers/${doneOffer.offer_id}/accept`, undefined, moto3);
await call('POST', `/deliveries/${doneDeliveryId}/advance`, { to: 'arrived_pickup' }, moto3);
await call('POST', `/deliveries/${doneDeliveryId}/advance`, { to: 'picked_up' }, moto3);
await call('POST', `/deliveries/${doneDeliveryId}/advance`, { to: 'arrived_dropoff' }, moto3);
r = await call('POST', `/deliveries/${doneDeliveryId}/confirm`, undefined, moto3);
ok(r.status === 200 && r.data.confirmed === true, 'entrega concluída pelo entregador', r);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === optBefore.balance_cents - doneQuote.total_cents
  && r.data.reserved_cents === optBefore.reserved_cents,
  'conclusão debita definitivo da reserva', r.data);
r = await call('GET', '/courier/me/earnings', undefined, moto3);
ok((r.data.transactions ?? []).some((t) => t.kind === 'courier_earning' && t.amount_cents === doneQuote.total_cents),
  'entregador recebeu 100% do frete', r.data.transactions);
await call('POST', '/courier/me/online', { online: false }, moto3);
// Simultâneas: mesmo saldo não paga duas corridas
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const simQuoteA = r.data.quote;
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const simQuoteB = r.data.quote;
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
const simOpt = r.data;
const simDebit = simOpt.available_cents - simQuoteA.total_cents;
if (simDebit > 0) await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: -simDebit }, sa);
const [sim1, sim2] = await Promise.all([
  call('POST', '/deliveries', deliveryBody(simQuoteA.id, 'app_credits'), shop2),
  call('POST', '/deliveries', deliveryBody(simQuoteB.id, 'app_credits'), shop2),
]);
const simOk = [sim1, sim2].filter((x) => x.status === 201);
const simFail = [sim1, sim2].filter((x) => x.status === 422 && x.data.error === 'insufficient_credits');
ok(simOk.length === 1 && simFail.length === 1,
  'duas chamadas simultâneas com saldo para uma: só uma reserva', { sim1: sim1.status, sim2: sim2.status });
if (simOk[0]) await call('POST', `/deliveries/${simOk[0].data.delivery_id}/cancel`, { reason: 'Fim do teste simultâneo' }, shop2);
if (simDebit > 0) await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: simDebit }, sa);



// ---- monetização etapa 3: painel, dashboard e ações nas assinaturas
r = await call('GET', '/admin/monetization/dashboard', undefined, ops);
ok(r.status === 403, 'dashboard é só do Super Admin', r.status);
r = await call('GET', '/admin/monetization/subscriptions', undefined, ops);
ok(r.status === 403, 'assinaturas do painel são só do Super Admin', r.status);
r = await call('GET', '/admin/monetization/dashboard', undefined, sa);
const dash = r.data;
ok(dash.revenue_total_cents === dash.subscription_revenue_cents
    + dash.recharge_fee_revenue_cents + dash.commission_revenue_cents,
  'dashboard: receita total = mensalidades + taxas de recarga + comissão', dash);
ok(dash.subscription_revenue_cents >= 19980 && dash.recharge_fee_revenue_cents >= 14000
  && dash.credits_sold_cents >= 240000 && dash.merchant_balance_cents > 0
  && dash.mrr_cents >= 19980 && dash.active_subscriptions >= 2
  && dash.trial_subscriptions >= 2 && dash.deliveries >= 1
  && dash.average_ticket_cents > 0 && dash.recharges_count >= 4,
  'dashboard: indicadores das etapas anteriores aparecem', dash);
ok(Array.isArray(dash.series) && dash.series.length === 30
  && dash.series.some((d) => d.revenue_cents > 0)
  && (dash.revenue_by_source ?? []).length === 3
  && (dash.recharges_by_package ?? []).some((p) => p.package_name === 'GO START'),
  'dashboard: séries diárias, receita por fonte e pacotes vendidos',
  { series: dash.series?.length, byPackage: dash.recharges_by_package });
r = await call('GET', `/admin/monetization/dashboard?courier_id=${moto5Id}`, undefined, sa);
ok(r.data.subscription_revenue_cents === 0 && r.data.recharge_fee_revenue_cents === 0,
  'dashboard filtrado por entregador sem pagamentos zera as receitas dele', r.data);
r = await call('GET', '/admin/monetization/subscriptions', undefined, sa);
const subRows = r.data.items ?? [];
const rowOf = (id) => subRows.find((x) => x.courier_id === id);
ok(subRows.length >= 4 && ['active', 'near_due'].includes(rowOf(moto4Id)?.status)
  && rowOf(moto5Id)?.status === 'trial' && rowOf(moto5Id)?.price_cents === 9990,
  'painel lista assinaturas com status derivado', subRows.map((x) => [x.courier_name, x.status]));
// Desconto, dias grátis, isenção, suspensão, cancelamento e reativação
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'discount', discount_bps: 1000, reason: 'Desconto de teste' }, sa);
ok(r.status === 200 && r.data.subscription.amount_due_cents === 8991,
  'admin aplica 10% de desconto na mensalidade', r.data.subscription?.amount_due_cents);
await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'discount', discount_bps: 0, reason: 'Remove desconto de teste' }, sa);
const moto5TrialEndBefore = rowOf(moto5Id).trial_ends_at;
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'grant_days', days: 10, reason: 'Dias grátis de teste' }, sa);
ok(r.status === 200 && r.data.item.trial_ends_at > moto5TrialEndBefore,
  'admin concede dias grátis e o período estende', r.data.item);
r = await call('POST', `/admin/monetization/subscriptions/${moto3Id}/action`,
  { action: 'exempt_temporary', days: 15, reason: 'Isenção de teste' }, sa);
ok(r.status === 200 && r.data.subscription.status === 'exempt',
  'admin isenta temporariamente', r.data.subscription?.status);
r = await call('POST', `/admin/monetization/subscriptions/${moto3Id}/action`,
  { action: 'reactivate', reason: 'Fim da isenção de teste' }, sa);
ok(r.status === 200 && r.data.subscription.status === 'trial',
  'reativar volta ao período gratuito vigente', r.data.subscription?.status);
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'suspend', reason: 'Suspensão de teste' }, sa);
ok(r.status === 200 && r.data.subscription.status === 'suspended' && r.data.subscription.blocked,
  'admin suspende e bloqueia chamados', r.data.subscription?.status);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto5);
ok(r.status === 402, 'suspenso não fica online', r);
await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'reactivate', reason: 'Fim da suspensão de teste' }, sa);
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'cancel', reason: 'Cancelamento de teste' }, sa);
ok(r.status === 200 && r.data.subscription.status === 'cancelled',
  'admin cancela a assinatura', r.data.subscription?.status);
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'reactivate', reason: 'Reativação de teste' }, sa);
ok(r.status === 200 && r.data.subscription.status === 'trial',
  'reativar após cancelar volta ao grátis vigente', r.data.subscription?.status);
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'grant_days', days: 5 }, sa);
ok(r.status === 400, 'ação sem motivo é recusada', r.status);
// Cobrança pelo admin confirma pelo webhook e estende o período
r = await call('POST', `/admin/monetization/subscriptions/${moto5Id}/action`,
  { action: 'charge', method: 'pix', reason: 'Cobrança de teste' }, sa);
ok(r.status === 200 && r.data.status === 'pending' && r.data.amount_cents === 9990,
  'admin gera cobrança da mensalidade', r.data);
await webhook('PAYMENT_CONFIRMED', { id: r.data.provider_payment_id, value: 99.90, netValue: 99.90 });
r = await call('GET', '/courier/me/subscription', undefined, moto5);
ok(r.data.paid_until && r.data.paid_until > r.data.trial_ends_at,
  'pagamento da cobrança estende além do grátis (sem perder o grátis)', r.data);
// Vencida: ajuste negativo, mensagem exata, bloqueio e inadimplência
r = await call('POST', `/admin/monetization/subscriptions/${moto4Id}/action`,
  { action: 'grant_days', days: -40, reason: 'Ajuste para teste de vencimento' }, sa);
ok(r.status === 200 && r.data.subscription.status === 'expired' && r.data.subscription.blocked
  && r.data.subscription.block_message
    === 'Sua assinatura está vencida. Regularize sua mensalidade para voltar a receber entregas.',
  'vencida bloqueia com a mensagem exata', r.data.subscription);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto4);
ok(r.status === 402
  && r.data.message === 'Sua assinatura está vencida. Regularize sua mensalidade para voltar a receber entregas.',
  'vencida não fica online (backend)', r);
r = await call('GET', '/admin/monetization/delinquency', undefined, sa);
ok((r.data.items ?? []).some((i) => i.courier_id === moto4Id && i.amount_cents === 9990
    && i.days_overdue >= 5) && r.data.total_cents >= 9990,
  'inadimplência lista a vencida com valor e dias de atraso', r.data.items);
r = await call('POST', `/admin/monetization/subscriptions/${moto4Id}/action`,
  { action: 'grant_days', days: 40, reason: 'Regularização de teste' }, sa);
ok(r.status === 200 && ['active', 'near_due'].includes(r.data.subscription.status)
  && !r.data.subscription.blocked,
  'regularizar desbloqueia automaticamente', r.data.subscription?.status);
r = await call('POST', '/courier/me/online', { online: true, lat: -12.546, lng: -55.712, accuracy: 10 }, moto4);
ok(r.status === 200, 'desbloqueado volta a ficar online', r.status);
await call('POST', '/courier/me/online', { online: false }, moto4);
// Transações, receitas, auditoria e exportação
r = await call('GET', '/admin/monetization/transactions', undefined, sa);
ok((r.data.items ?? []).some((i) => i.kind === 'subscription')
  && (r.data.items ?? []).some((i) => i.kind === 'recharge'),
  'transações unem mensalidades e recargas', (r.data.items ?? []).length);
r = await call('GET', '/admin/monetization/revenues', undefined, sa);
ok(r.data.total_cents > 0
  && r.data.total_cents === (r.data.items ?? []).reduce((a, i) => a + i.amount_cents, 0),
  'receitas somam mensalidade + taxa de recarga + comissão', r.data.total_cents);
r = await call('GET', '/admin/monetization/audit', undefined, sa);
ok((r.data.items ?? []).some((i) => i.action === 'monetization.subscription_action' && i.reason)
  && (r.data.items ?? []).some((i) => i.changes && (i.changes.before || i.changes.after)),
  'auditoria registra ação, motivo e antes/depois', (r.data.items ?? []).length);
{
  const res = await fetch(`${API}/admin/monetization/export.csv`,
    { headers: { Authorization: `Bearer ${sa}` } });
  const text = await res.text();
  ok(res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/csv')
    && text.includes('valor_centavos') && text.includes('recharge'),
    'exportação CSV das transações filtradas', res.headers.get('content-type'));
}



// ---- monetização etapa 4: seletor de modelo e restaurar anterior
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
const balBeforeModels = { balance: r.data.balance_cents, reserved: r.data.reserved_cents };
r = await call('GET', '/courier/me/subscription', undefined, moto4);
const moto4PaidUntil = r.data.paid_until;
r = await call('GET', '/admin/monetization/config', undefined, sa);
ok(r.data.model === 'go' && r.data.has_previous === true && r.data.previous,
  'config atual é o modelo GO e há modelo anterior guardado', r.data.model);
r = await call('POST', '/admin/monetization/restore-previous', { reason: 'Teste' }, ops);
ok(r.status === 403, 'restaurar é só do Super Admin', r.status);
r = await call('POST', '/admin/monetization/restore-previous', {}, sa);
ok(r.status === 400, 'restaurar sem motivo é recusado', r.status);
// Modelo 1: comissão (funcionamento anterior, sem mensalidade)
r = await call('PUT', '/admin/monetization/config',
  { model: 'commission', reason: 'Voltar à comissão (teste)' }, sa);
ok(r.status === 200 && r.data.model === 'commission'
  && r.data.toggles.subscriptions === false && r.data.toggles.commission === true
  && r.data.toggles.recharge_fee === false,
  'seletor: modelo comissão aplica o preset', r.data.toggles);
r = await call('GET', '/monetization/public');
ok(r.data.model === 'commission' && r.data.subscription.enabled === false,
  'público reflete o modelo comissão', r.data.model);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
ok(r.data.quote.platform_fee_cents > 0
  && r.data.quote.courier_payout_cents === r.data.quote.total_cents - r.data.quote.platform_fee_cents,
  'comissão volta a sair do frete na cotação', r.data.quote);
r = await call('GET', '/courier/me/subscription', undefined, moto4);
ok(r.data.blocked === false && r.data.eligible === true,
  'sem mensalidade ninguém fica bloqueado', r.data.status);
// Modelo 3: híbrido (assinatura + comissão + taxa de recarga)
r = await call('PUT', '/admin/monetization/config',
  { model: 'hybrid', reason: 'Modelo híbrido (teste)' }, sa);
ok(r.data.model === 'hybrid' && r.data.toggles.subscriptions === true
  && r.data.toggles.commission === true && r.data.toggles.recharge_fee === true,
  'seletor: modelo híbrido liga tudo', r.data.toggles);
// Modelo 2: só assinatura (zero comissão, sem taxa de recarga)
r = await call('PUT', '/admin/monetization/config',
  { model: 'subscription', reason: 'Modelo assinatura (teste)' }, sa);
ok(r.data.model === 'subscription' && r.data.toggles.commission === false
  && r.data.toggles.recharge_fee === false,
  'seletor: modelo assinatura desliga comissão e taxa', r.data.toggles);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
ok(r.data.quote.platform_fee_cents === 0
  && r.data.quote.courier_payout_cents === r.data.quote.total_cents,
  'modelo assinatura: 100% do frete ao entregador', r.data.quote);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.fee_enabled === false && r.data.packages.every((p) => p.fee_cents === 0),
  'sem taxa de recarga os pacotes vão sem taxa', r.data.fee_enabled);
// Restaurar anterior volta ao híbrido; restaurar de novo desfaz
r = await call('POST', '/admin/monetization/restore-previous',
  { reason: 'Restaurar híbrido (teste)' }, sa);
ok(r.status === 200 && r.data.model === 'hybrid' && r.data.restored === true,
  'restaurar anterior volta ao modelo híbrido', r.data.model);
r = await call('POST', '/admin/monetization/restore-previous',
  { reason: 'Desfazer restauração (teste)' }, sa);
ok(r.status === 200 && r.data.model === 'subscription',
  'restaurar de novo desfaz a restauração', r.data.model);
// Volta ao modelo GO para o restante do smoke
r = await call('PUT', '/admin/monetization/config',
  { model: 'go', reason: 'Modelo GO (teste)' }, sa);
ok(r.data.model === 'go' && r.data.toggles.subscriptions === true
  && r.data.toggles.commission === false && r.data.toggles.recharge_fee === true,
  'seletor: modelo GO (mensalidade + taxa, zero comissão)', r.data.toggles);
// Toggles individuais vencem o preset
r = await call('PUT', '/admin/monetization/config',
  { toggles: { bonuses: false }, reason: 'Bonificações desligadas (teste)' }, sa);
ok(r.data.model === 'go' && r.data.toggles.bonuses === false,
  'toggle individual sem trocar o modelo', r.data.toggles);
await call('PUT', '/admin/monetization/config',
  { toggles: { bonuses: true }, reason: 'Bonificações religadas' }, sa);
// Saldos e assinaturas pagas intactos nas trocas/restaurações
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === balBeforeModels.balance
  && r.data.reserved_cents === balBeforeModels.reserved,
  'trocas de modelo não tocam saldo nem reserva do lojista', r.data);
r = await call('GET', '/courier/me/subscription', undefined, moto4);
ok(r.data.paid_until === moto4PaidUntil,
  'trocas de modelo não tocam assinatura paga', r.data.paid_until);
r = await call('GET', '/admin/monetization/audit', undefined, sa);
ok((r.data.items ?? []).some((i) => i.action === 'monetization.config_restore'
    && i.reason === 'Restaurar híbrido (teste)'),
  'auditoria registra a restauração com motivo', (r.data.items ?? []).length);



// ---- etapa 5: motoboy offline na última posição (marcador vermelho)
await call('POST', '/courier/me/online', { online: true, lat: -12.5461, lng: -55.7123, accuracy: 10 }, moto3);
await call('POST', '/courier/me/online', { online: false }, moto3);
r = await call('GET', '/merchant/couriers-near?lat=-12.545&lng=-55.711', undefined, shop2);
const nearMoto3 = (r.data.couriers ?? []).find((c) => c.id === moto3Id);
ok(!!nearMoto3 && nearMoto3.status === 'offline' && nearMoto3.is_online === false
  && nearMoto3.busy === false && nearMoto3.lat === -12.546 && nearMoto3.lng === -55.712
  && !!nearMoto3.last_location_at && r.data.offline_count >= 1,
  'lojista vê offline na última posição aproximada (~100 m) com horário', nearMoto3);
ok(!!nearMoto3 && !('email' in nearMoto3) && !('phone' in nearMoto3) && !('cpf' in nearMoto3),
  'mapa do lojista não expõe dados além de nome/avatar/status/posição', nearMoto3);
r = await call('GET', '/admin/online-couriers', undefined, sa);
const adminMoto3 = (r.data.couriers ?? []).find((c) => c.courier_id === moto3Id);
ok(!!adminMoto3 && adminMoto3.status === 'offline' && adminMoto3.is_online === false
  && adminMoto3.lat === -12.546 && adminMoto3.lng === -55.712
  && !!adminMoto3.last_location_at
  && (r.data.offline_couriers ?? []).some((c) => c.courier_id === moto3Id),
  'admin vê offline na última posição aproximada com horário', adminMoto3);
// Offline não recebe chamado
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const offlineQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(offlineQuote.id, 'app_credits'), shop2);
const offlineDeliveryId = r.data.delivery_id;
await new Promise((res) => setTimeout(res, 2500));
r = await call('GET', '/courier/offers', undefined, moto3);
ok(!(r.data.offers ?? []).some((o) => o.delivery_id === offlineDeliveryId),
  'offline não recebe chamado', r.data.offers);
await call('POST', `/deliveries/${offlineDeliveryId}/cancel`, { reason: 'Fim do teste offline' }, shop2);


// ---- publicação de versão
r = await call('GET', '/app-version');
ok(r.status === 200 && r.data.version === '1.0.0' && r.data.seq === 0, 'versão publicada inicial é 1.0.0, sequência 0', r);
r = await call('GET', '/admin/app-release', undefined, ops);
ok(r.status === 403, 'equipe com permissão releases (não superadmin) não vê o estado da versão', r);
r = await call('GET', '/admin/app-release', undefined, sa);
ok(r.status === 200 && r.data.release.published_version === '1.0.0' && r.data.release.preview_version === null, 'superadmin vê o estado da versão', r);
r = await call('POST', '/admin/app-release/publish', {}, sa);
ok(r.status === 409 && r.data.error === 'no_preview_version', 'publicar sem preparação é recusado', r);
r = await call('POST', '/admin/app-release/preview', { version: '1.1', notes: 'x' }, sa);
ok(r.status === 400 && r.data.error === 'invalid_version', 'versão fora do formato x.y.z é recusada', r);
r = await call('POST', '/admin/app-release/preview', { version: '1.0.0', notes: 'x' }, sa);
ok(r.status === 409 && r.data.error === 'version_not_newer', 'preparação precisa ser maior que a publicada', r);
r = await call('POST', '/admin/app-release/preview', { version: '1.1.0', notes: 'Novidades do painel.' }, sa);
ok(r.status === 200 && r.data.release.preview_version === '1.1.0' && r.data.release.published_version === '1.0.0', 'preparação salva sem publicar', r);
r = await call('GET', '/app-version');
ok(r.data.version === '1.0.0', 'usuário continua na versão antiga durante a preparação', r);
r = await call('POST', '/admin/app-release/publish-next', { app_version: '1.1.0' }, ops);
ok(r.status === 403, 'equipe com permissão releases (não superadmin) não atualiza em um clique', r);
r = await call('POST', '/admin/app-release/publish-next', { app_version: '1.3.0' }, sa);
ok(r.status === 200 && r.data.release.published_version === '1.3.0' && r.data.release.preview_version === null && r.data.release.published_by_name === 'Super Admin', 'botão Atualizar publica exatamente a versão implantada (1.0.0 -> 1.3.0, sem inflar)', r);
r = await call('GET', '/app-version');
ok(r.data.version === '1.3.0' && !!r.data.published_at && r.data.seq === 1, 'usuário recebe a versão do clique único, sequência sobe', r);
r = await call('POST', '/admin/app-release/publish-next', { app_version: '1.3.0' }, sa);
ok(r.status === 409 && r.data.error === 'no_update_available', 'sem atualização disponível, o clique é recusado', r);
r = await call('GET', '/app-version');
ok(r.data.version === '1.3.0', 'recusa não altera a versão publicada', r);
// detecção automática por build: deploy novo sem subir o número no código
r = await call('GET', '/admin/app-release?app_version=1.3.0&build_id=build-a', undefined, sa);
ok(r.status === 200 && r.data.release.update_available === true && r.data.release.pending_count === 1, 'build novo (publicado vazio) mostra atualização disponível, badge 1', r);
r = await call('GET', '/admin/app-release?app_version=1.3.0&build_id=build-a2', undefined, sa);
ok(r.data.release.pending_count === 2, 'segundo deploy visto antes de publicar: badge conta 2', r);
r = await call('POST', '/admin/app-release/publish-next', { app_version: '1.3.0', build_id: 'build-a' }, sa);
ok(r.status === 200 && r.data.release.published_version === '1.3.1' && r.data.release.published_build_id === 'build-a', 'clique com build novo sobe o número sozinho (1.3.0 -> 1.3.1) e grava o build', r);
r = await call('GET', '/app-version');
ok(r.data.version === '1.3.1' && r.data.build_id === 'build-a' && r.data.seq === 2, 'usuário recebe versão, build e sequência publicados', r);
r = await call('GET', '/admin/app-release?app_version=1.3.0&build_id=build-a', undefined, sa);
ok(r.data.release.update_available === false && r.data.release.pending_count === 0, 'mesmo build publicado: botão e badge somem', r);
r = await call('POST', '/admin/app-release/publish-next', { app_version: '1.3.0', build_id: 'build-a' }, sa);
ok(r.status === 409 && r.data.error === 'no_update_available', 'mesmo build: clique recusado', r);
r = await call('POST', '/admin/app-release/publish-next', { app_version: '1.3.0', build_id: 'build-b' }, sa);
ok(r.status === 200 && r.data.release.published_version === '1.3.2' && r.data.release.published_build_id === 'build-b', 'próximo deploy publica de novo subindo o número (1.3.2)', r);

// ---- desafios: meta, bônus creditado uma única vez, benefício manual
const chWindow = { starts_at: new Date(Date.now() - 3600e3).toISOString(), ends_at: new Date(Date.now() + 86400e3).toISOString() };
r = await call('POST', '/admin/challenges', { title: 'Faça 1 entrega hoje', target_deliveries: 1, reward_kind: 'bonus', bonus_cents: 3000, ...chWindow }, ops);
ok(r.status === 403, 'equipe (não superadmin) não lança desafio', r);
r = await call('POST', '/admin/challenges', { title: 'Faça 1 entrega hoje', target_deliveries: 1, reward_kind: 'bonus', bonus_cents: 3000, ...chWindow }, sa);
ok(r.status === 201 && r.data.challenge.id, 'superadmin lança desafio com bônus', r);
const challengeId = r.data.challenge.id;
r = await call('GET', '/courier/me/challenges', undefined, moto2);
ok(r.data.challenges?.find((c) => c.id === challengeId)?.progress === 0, 'motoboy vê o desafio com progresso 0', r.data.challenges);
r = await call('GET', '/courier/me', undefined, moto2);
const balanceBefore = Number(r.data.wallet?.available_cents ?? 0);
// conclui a entrega aceita (2 paradas, na ordem) -> desafio completa e credita
await call('POST', `/deliveries/${multiOffer.delivery_id}/advance`, { to: 'arrived_pickup' }, moto2);
await call('POST', `/deliveries/${multiOffer.delivery_id}/advance`, { to: 'picked_up' }, moto2);
await call('POST', `/deliveries/${multiOffer.delivery_id}/advance`, { to: 'arrived_dropoff' }, moto2);
r = await call('POST', `/deliveries/${multiOffer.delivery_id}/stops/1/confirm`, undefined, moto2);
ok(r.status === 200 && r.data.remaining === 1, 'parada 01 confirmada', r);
r = await call('POST', `/deliveries/${multiOffer.delivery_id}/stops/2/confirm`, undefined, moto2);
ok(r.status === 200 && r.data.finished === true, 'parada 02 finaliza a entrega', r);
r = await call('GET', '/courier/me/challenges', undefined, moto2);
const doneCh = r.data.challenges?.find((c) => c.id === challengeId);
ok(doneCh?.progress === 1 && !!doneCh.completed_at, 'desafio completado com progresso real', doneCh);
r = await call('GET', '/courier/me/earnings', undefined, moto2);
const bonusTxs = (r.data.transactions ?? []).filter((t) => t.kind === 'challenge_bonus');
ok(bonusTxs.length === 1 && bonusTxs[0].amount_cents === 3000, 'bônus de R$ 30 creditado no ledger', bonusTxs);
ok(Number(r.data.wallet?.available_cents ?? 0) >= balanceBefore + 3000, 'saldo do motoboy subiu com o bônus', r.data.wallet);
// avaliar de novo não credita duas vezes
await call('GET', '/courier/me/challenges', undefined, moto2);
r = await call('GET', '/courier/me/earnings', undefined, moto2);
ok((r.data.transactions ?? []).filter((t) => t.kind === 'challenge_bonus').length === 1,
  'bônus creditado uma única vez', r.data.transactions?.filter((t) => t.kind === 'challenge_bonus'));
r = await call('GET', '/admin/challenges', undefined, sa);
ok(r.data.completions?.some((c) => c.challenge_id === challengeId && c.courier_name === 'Joao Entregador' && c.bonus_cents === 3000),
  'admin vê quem completou o desafio', r.data.completions);
// benefício manual lançado depois: completa retroativo, sem crédito
r = await call('POST', '/admin/challenges', { title: 'Entregue e ganhe', target_deliveries: 1, reward_kind: 'manual', benefit_text: '1 troca de óleo grátis', ...chWindow }, sa);
const manualId = r.data.challenge.id;
r = await call('GET', '/courier/me/challenges', undefined, moto2);
ok(!!r.data.challenges?.find((c) => c.id === manualId)?.completed_at, 'desafio manual completa e registra', r.data.challenges);
r = await call('GET', '/courier/me/earnings', undefined, moto2);
ok((r.data.transactions ?? []).filter((t) => t.kind === 'challenge_bonus').length === 1,
  'benefício manual não credita dinheiro', r.data.transactions?.filter((t) => t.kind === 'challenge_bonus'));


// ---- assinatura de push (web-push/VAPID): grava, atualiza e remove
// Sem VAPID no ambiente, o servidor gera o par uma vez e guarda no banco:
r = await call('GET', '/capabilities');
ok(r.data.push === true && typeof r.data.vapid_public_key === 'string' && r.data.vapid_public_key.length > 40,
  'capabilities.push ativo sem cadastro manual, com chave pública VAPID', r);
const vapidKey1 = r.data.vapid_public_key;
r = await call('GET', '/capabilities');
ok(r.data.vapid_public_key === vapidKey1, 'chave VAPID reutilizada, não regenera a cada chamada', r);
const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/teste-abc', p256dh: Buffer.alloc(65, 1).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') };
r = await call('POST', '/push-subscriptions', sub);
ok(r.status === 401, 'assinatura de push sem login é recusada', r);
r = await call('POST', '/push-subscriptions', sub, shop);
ok(r.status === 201, 'lojista registra assinatura de push do aparelho', r);
r = await call('POST', '/push-subscriptions', { ...sub, auth: Buffer.alloc(16, 3).toString('base64url') }, shop);
ok(r.status === 201, 'mesmo aparelho renova a assinatura sem duplicar', r);
r = await call('POST', '/push-subscriptions', { ...sub, endpoint: 'http://169.254.169.254/latest/meta-data' }, shop);
ok(r.status === 400, 'endpoint de push fora da allowlist é recusado (SSRF)', r);
r = await call('DELETE', '/push-subscriptions', { endpoint: sub.endpoint }, shop);
ok(r.status === 200, 'assinatura de push removida', r);

// ---- segurança do dinheiro: cupom uso único, valor do webhook, parcial
await call('PUT', '/admin/monetization/config', { coupons_enabled: true, reason: 'Cupons (segurança)' }, sa);
r = await call('POST', '/admin/monetization/coupons', { code: 'SEG1', discount_bps: 1000, max_uses: 1 }, sa);
ok(r.status === 201, 'admin cria cupom de uso único', r.data);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
const balSeg = r.data.balance_cents;
r = await call('POST', '/merchant/recharge', { amount_cents: 10000, method: 'pix', coupon_code: 'SEG1' }, shop2);
const recSeg = r.data;
ok(r.status === 200 && recSeg.credits_cents === 9190, 'primeira recarga com o cupom reserva o uso', recSeg);
r = await call('POST', '/merchant/recharge', { amount_cents: 10000, method: 'pix', coupon_code: 'SEG1' }, shop2);
ok(r.status === 422 && r.data.error === 'coupon_invalid',
  'segunda recarga pendente com cupom de uso único é recusada', r);
r = await webhook('PAYMENT_CONFIRMED', { id: recSeg.provider_payment_id, value: 1, netValue: 1 });
ok(r.status === 422, 'webhook com valor menor que o esperado é recusado', r);
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === balSeg, 'subpagamento não credita', r.data);
await webhook('PAYMENT_CONFIRMED', { id: recSeg.provider_payment_id, value: 100, netValue: 100 });
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === balSeg + 9190, 'valor correto credita o saldo líquido', r.data);
await webhook('PAYMENT_PARTIALLY_REFUNDED', { id: recSeg.provider_payment_id, value: 100 });
r = await call('GET', '/merchant/recharge/options', undefined, shop2);
ok(r.data.balance_cents === balSeg + 9190 && r.data.last_recharge?.status === 'confirmed',
  'estorno parcial não retira todos os créditos', r.data.last_recharge);
await call('PUT', '/admin/monetization/config', { coupons_enabled: false, reason: 'Cupons desligados (segurança)' }, sa);

console.log(failures ? `\n${failures} falha(s)` : '\n✔ API do painel OK');
process.exit(failures ? 1 : 0);
