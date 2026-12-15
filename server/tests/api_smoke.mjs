// Teste de fumaça da API com o painel administrativo (rode com a API no ar):
//   API=http://localhost:3999 SETUP_EMAIL=... SETUP_CODE=... node tests/api_smoke.mjs
const API = process.env.API ?? 'http://localhost:3999';
const SETUP_EMAIL = process.env.SETUP_EMAIL ?? 'super@teste.dev';
const SETUP_CODE = process.env.SETUP_CODE ?? 'ativa-123456';
let failures = 0;

async function call(method, path, body, token, form) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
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
const sa = r.data.access_token;
r = await call('POST', '/admin/setup', { email: SETUP_EMAIL, code: 'errado-000', password: 'nova12345' });
ok(r.status === 401, 'redefinir senha com código errado é recusado', r);
r = await call('GET', '/admin/setup');
ok(r.data.available === true && r.data.mode === 'reset', 'depois do primeiro acesso a tela vira redefinição de senha', r);
r = await call('POST', '/admin/setup', { email: SETUP_EMAIL, code: SETUP_CODE, password: 'nova12345' });
ok(r.status === 201 && r.data.access_token && r.data.user.role === 'admin', 'superadmin redefine a senha com o código e entra', r);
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
  'lojista vê entregadores próximos (posição aproximada) e contagem offline', r);
r = await call('GET', '/merchant/couriers-near?lat=-12.545&lng=-55.711', undefined, sa);
ok(r.status === 403, 'admin não usa a tela de entregadores do lojista', r);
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
r = await call('PUT', '/admin/dynamics', { dynamics: { offer_ttl_s: 45 }, pricing: { base_fare_cents: 1000, included_distance_m: 2000, per_km_cents: 200, platform_fee_bps: 1500 } }, sa);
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
r = await call('POST', '/deliveries', {
  quote_id: routeQuote.id,
  pickup: { name: 'Mercado Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente Um', phone: '66999990001' },
  dropoff: { address: 'Rua A', number: '10', district: 'Centro' },
  package: { category: 'food', size: 'small' },
  payment_method: 'pix',
  third_party_pix_acknowledged: true,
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
ok(r.status === 200 && r.data.balance_cents === 10000, 'superadmin adiciona R$ 100 em créditos', r);
r = await call('GET', '/merchant/credits', undefined, shop2);
ok(r.data.balance_cents === 10000 && r.data.transactions.length === 1, 'lojista vê saldo e extrato de créditos', r);
const deliveryBody = (quoteId, method, ack) => ({
  quote_id: quoteId,
  pickup: { name: 'Padaria Teste', address: 'Av. Brasil, 100' },
  recipient: { name: 'Cliente Credito', phone: '66999990003' },
  dropoff: { address: 'Rua C', number: '30', district: 'Centro' },
  package: { category: 'food', size: 'small' },
  payment_method: method, third_party_pix_acknowledged: ack,
});
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.56, lng: -55.72 } }, shop2);
const creditQuote = r.data.quote;
r = await call('POST', '/deliveries', deliveryBody(creditQuote.id, 'pix', false), shop2);
ok(r.status === 422 && r.data.error === 'third_party_pix_not_acknowledged', 'Pix para terceiro sem confirmação de ciência é recusado', r);
r = await call('POST', '/deliveries', deliveryBody(creditQuote.id, 'app_credits'), shop2);
ok(r.status === 201 && r.data.delivery_id && r.data.credit_balance_cents === 10000 - creditQuote.total_cents,
  'lojista chama pagando com créditos e o saldo debita', r);
const creditDeliveryId = r.data.delivery_id;
r = await call('POST', `/deliveries/${creditDeliveryId}/cancel`, { reason: 'Teste de estorno' }, shop2);
ok(r.status === 200 && r.data.refund === 'credits', 'cancelar antes da coleta devolve o crédito', r);
r = await call('GET', '/merchant/credits', undefined, shop2);
ok(r.data.balance_cents === 10000, 'saldo volta ao valor cheio após o estorno', r);
r = await call('POST', `/admin/merchants/${shopId}/credits`, { amount_cents: -9900 }, sa);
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
const sub = { endpoint: 'https://push.example.test/sub/abc', p256dh: 'chave-p256dh-teste', auth: 'auth-teste' };
r = await call('POST', '/push-subscriptions', sub);
ok(r.status === 401, 'assinatura de push sem login é recusada', r);
r = await call('POST', '/push-subscriptions', sub, shop);
ok(r.status === 201, 'lojista registra assinatura de push do aparelho', r);
r = await call('POST', '/push-subscriptions', { ...sub, auth: 'auth-nova' }, shop);
ok(r.status === 201, 'mesmo aparelho renova a assinatura sem duplicar', r);
r = await call('DELETE', '/push-subscriptions', { endpoint: sub.endpoint }, shop);
ok(r.status === 200, 'assinatura de push removida', r);

console.log(failures ? `\n${failures} falha(s)` : '\n✔ API do painel OK');
process.exit(failures ? 1 : 0);
