// Sem gateway configurado (sem ASAAS_API_KEY e sem GO_TEST_PAYMENTS):
// cobrar mensalidade/recarga responde 503 integration_not_configured,
// sem fingir cobrança nem creditar nada.
//   API=http://localhost:3999 SETUP_EMAIL=... SETUP_CODE=... node tests/no_gateway_smoke.mjs
const API = process.env.API ?? 'http://localhost:3999';
const SETUP_EMAIL = process.env.SETUP_EMAIL ?? 'super@teste.dev';
const SETUP_CODE = process.env.SETUP_CODE ?? 'ci-setup-9f27c1a4b8d3e6f05a2c7b91';
let failures = 0;

async function call(method, path, body, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
function ok(cond, msg, extra) {
  if (cond) console.log(`ok - ${msg}`);
  else { failures++; console.log(`FALHOU - ${msg}`, extra ? JSON.stringify(extra) : ''); }
}

let r = await call('POST', '/admin/setup', {
  email: SETUP_EMAIL, code: SETUP_CODE, full_name: 'Super Admin', password: 'senha1234',
});
ok(r.status === 201 && r.data.access_token, 'superadmin criado', r);
const sa = r.data.access_token;

r = await call('GET', '/capabilities');
ok(r.data.payments === false, 'capabilities.payments=false sem chave do gateway', r.data);

// Ativa o modelo GO sem período grátis: aprovado nasce aguardando pagamento.
r = await call('PUT', '/admin/monetization/config',
  { model: 'go', trial_enabled: false, reason: 'Teste sem gateway' }, sa);
ok(r.status === 200 && r.data.model === 'go', 'modelo GO ativado para o teste', r.data);

r = await call('POST', '/auth/signup', {
  email: 'moto@teste.dev', password: 'moto12345',
  metadata: { role: 'courier', full_name: 'Joao Entregador', cpf: '52998224725' },
});
ok(r.status === 201, 'entregador se cadastra', r);
const moto = r.data.access_token; const motoId = r.data.user.id;
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const form = new FormData(); form.append('file', new Blob([png], { type: 'image/png' }), 'cnh.png');
await fetch(`${API}/admin/couriers/${motoId}/documents/cnh/replace`, {
  method: 'POST', headers: { Authorization: `Bearer ${sa}` }, body: form,
});
await call('POST', `/admin/couriers/${motoId}/decision`, { status: 'approved' }, sa);
r = await call('GET', '/courier/me/subscription', undefined, moto);
ok(r.data.status === 'awaiting_payment' && r.data.blocked === true,
  'aprovado sem grátis aguarda pagamento', r.data);

r = await call('POST', '/courier/me/subscription/pay', { method: 'pix' }, moto);
ok(r.status === 503 && r.data.error === 'integration_not_configured' && !!r.data.message,
  'pagar mensalidade sem gateway: 503 honesto, nenhuma cobrança fingida', r);
r = await call('POST', '/courier/me/subscription/pay', { method: 'credit_card' }, moto);
ok(r.status === 503 && r.data.error === 'integration_not_configured',
  'cartão sem gateway também é 503 honesto', r);
r = await call('GET', '/courier/me/subscription', undefined, moto);
ok(r.data.blocked === true && (r.data.payments ?? []).length === 0,
  'nenhum pagamento fantasma foi registrado', r.data);

r = await call('POST', '/auth/signup', {
  email: 'loja@teste.dev', password: 'loja12345',
  metadata: { role: 'merchant', full_name: 'Ana Lojista', trade_name: 'Padaria Teste' },
});
ok(r.status === 201, 'lojista se cadastra', r);
const shop = r.data.access_token;
r = await call('GET', '/merchant/recharge/options', undefined, shop);
ok((r.data.packages ?? []).length === 6 && r.data.balance_cents === 0,
  'pacotes visíveis mesmo sem gateway', r.data.packages?.length);
r = await call('POST', '/merchant/recharge',
  { package_id: r.data.packages[0].id, method: 'pix' }, shop);
ok(r.status === 503 && r.data.error === 'integration_not_configured',
  'recarregar sem gateway: 503 honesto, nenhuma cobrança fingida', r);
r = await call('GET', '/merchant/recharge/history', undefined, shop);
ok((r.data.items ?? []).length === 0, 'nenhuma recarga fantasma registrada', r.data);

console.log(failures ? `\n${failures} falha(s)` : '\n✔ Sem gateway: degradação honesta OK');
process.exit(failures ? 1 : 0);
