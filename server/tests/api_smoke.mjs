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
ok(r.data.admin?.is_superadmin === true && r.data.admin.permissions.length === 12, 'superadmin com as 12 áreas', r);

// ---- convite da equipe por link
r = await call('POST', '/admin/invites', { email: 'ops@teste.dev', full_name: 'Operador Teste', permissions: ['couriers', 'deliveries'] }, sa);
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

// ---- lojista, cupom e banners
r = await call('POST', '/auth/signup', { email: 'loja@teste.dev', password: 'loja12345', metadata: { role: 'merchant', full_name: 'Ana Lojista', trade_name: 'Padaria Teste' } });
ok(r.status === 201, 'lojista se cadastra', r);
const shop = r.data.access_token;
r = await call('GET', '/admin/dashboard', undefined, shop);
ok(r.status === 403, 'lojista não acessa o painel', r);
r = await call('POST', '/admin/promotions', { code: 'bemvindo', title: 'Primeira entrega', discount_type: 'percent', discount_value: 5000, max_uses_per_merchant: 1 }, sa);
ok(r.status === 200 && r.data.id, 'superadmin cria cupom', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 }, coupon: 'BEMVINDO' }, shop);
ok(r.status === 200 && r.data.quote.discount_cents > 0 && r.data.quote.total_cents === r.data.quote.original_total_cents - r.data.quote.discount_cents,
  'cotação com cupom aplica o desconto', r);
r = await call('POST', '/deliveries/quote', { pickup: { lat: -12.545, lng: -55.711 }, dropoff: { lat: -12.58, lng: -55.73 }, coupon: 'NAOEXISTE' }, shop);
ok(r.status === 200 && r.data.coupon_error === 'promotion_not_found' && r.data.quote.discount_cents === 0, 'cupom inexistente não bloqueia a cotação', r);

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const form = new FormData(); form.append('file', new Blob([png], { type: 'image/png' }), 'banner.png');
r = await call('POST', '/uploads/banners', undefined, sa, form);
ok(r.status === 201 && r.data.path, 'superadmin envia imagem de banner', r);
const img = r.data.path;
const form2 = new FormData(); form2.append('file', new Blob([png], { type: 'image/png' }), 'x.png');
r = await call('POST', '/uploads/banners', undefined, shop, form2);
ok(r.status === 403, 'lojista não envia imagem de banner', r);
r = await call('POST', '/admin/banners', { title: 'Frete com desconto', audience: 'merchants', image_path: img, cta_label: 'Usar cupom', link_url: '/lojista?nova=1' }, sa);
ok(r.status === 200, 'banner criado', r);
r = await call('GET', '/banners', undefined, shop);
ok(r.data.banners?.length === 1 && r.data.banners[0].image_path === img, 'lojista recebe o banner do seu público', r);
r = await call('GET', '/banners');
ok(r.data.banners?.length === 0, 'visitante da landing não vê banner de lojistas', r);
const pub = await fetch(`${API}/files/banners/${img}`);
ok(pub.status === 200, 'imagem do banner é pública');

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

console.log(failures ? `\n${failures} falha(s)` : '\n✔ API do painel OK');
process.exit(failures ? 1 : 0);
