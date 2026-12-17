import assert from 'node:assert/strict';
const device='abcdabcd-1234-1234-1234-abcdabcdabcd';
async function post(path,body,token,ip='192.0.2.10',key='',expected=200) {
  const response=await fetch('http://127.0.0.1:3999'+path,{method:'POST',headers:{
    'Content-Type':'application/json','X-Forwarded-For':ip,'X-GO-Device':key,
    ...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,expected,path+' '+(result.message??''));
  return result;
}
const password='TesteGo!2026x'; // conforme a política de senha (10+, letras+números, sem sequência)
const admin=(await post('/admin/setup',{email:'admin@example.test',code:'ci-setup-9f27c1a4b8d3e6f05a2c7b91',password,full_name:'Super Admin'},null,undefined,'',201)).access_token;
assert.ok(admin);
for (const role of ['merchant','courier']) {
  const email=role+'@example.test';
  const data={role,email,full_name:'Conta Teste',phone:'66999999999',cpf:'52998224725',trade_name:'Loja Teste'};
  const {id}=await post('/admin/people',{password,data},admin);
  const path='/admin/people/'+id;
  await post(path+'/edit',{...data,full_name:'Nome atualizado'},admin);
  const ip='192.0.2.11';
  const login=(addr=ip,key=device,status=200)=>post('/auth/login',{email,password},null,addr,key,status);
  const client=await login();
  await post(path+'/edit',data,client.access_token,ip,device,403);
  const act=(action,extra={})=>post(path+'/access',{role,action,reason:'Teste',...extra},admin);
  await act('suspend',{until:new Date(Date.now()+60000).toISOString()});
  await login(ip,device,403);
  // Access token emitido antes da suspensão também morre (blocked_at).
  const me=await fetch('http://127.0.0.1:3999/me',{headers:{Authorization:'Bearer '+client.access_token,'X-Forwarded-For':'192.0.2.20'}});
  assert.equal(me.status,401);
  await act('restore');
  await act('ban');
  if(role==='courier') {
    for (const [addr,key] of [[ip,''],['192.0.2.12',device]]) {
      const r=await fetch('http://127.0.0.1:3999/access/check',{headers:{'X-Forwarded-For':addr,'X-GO-Device':key}});
      assert.equal(r.status,403);
    }
  }
  await act('restore');
  await login(); // restore pós-ban limpa banned_at: login e gate voltam
  await act('delete',{confirm:'EXCLUIR'});
  const next=await post('/admin/people',{password,data},admin);
  assert.notEqual(next.id,id);
  await login();
}
console.log('Gestão de cadastros OK');

const publicVersion = async () => (await (await fetch('http://127.0.0.1:3999/app-version')).json()).version;
assert.equal(await publicVersion(),'1.0.0');
await post('/admin/app-release/preview',{version:'1.1.1',build_id:'stable-previous'},admin);
await post('/admin/app-release/publish',{},admin);
assert.equal(await publicVersion(),'1.1.1');
const state=await fetch('http://127.0.0.1:3999/admin/app-release',{headers:{Authorization:'Bearer '+admin}});
assert.equal((await state.json()).release.published_version,'1.1.1');
assert.equal(await publicVersion(),'1.1.1');
await post('/admin/app-release/publish-next',{app_version:'1.3.0',build_id:'review-current'},admin);
assert.equal(await publicVersion(),'1.3.0');
await post('/admin/app-release/publish-next',{app_version:'1.3.0',build_id:'review-current'},admin,undefined,'',409);

const api='http://127.0.0.1:3999';
async function send(method,path,token,body,expected=200){
  const headers={Authorization:'Bearer '+token};
  if(body && !(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body);}
  const r=await fetch(api+path,{method,headers,body});
  const data=await r.json();
  assert.equal(r.status,expected,path+' '+(data.message||''));
  return data;
}
async function upload(bucket,token) {
  const form=new FormData();
  form.append('file',new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')],{type:'image/png'}),'teste.png');
  return (await send('POST','/uploads/'+bucket,token,form,201)).path;
}
const auth=async role=>(await post('/auth/login',{email:role+'@example.test',password})).access_token;
const shop=await auth('merchant'), courier=await auth('courier');
const entry={mobile:await upload('splash',admin),tablet:null,desktop:null};
await send('POST','/admin/merchant-entry',shop,entry,403);
await send('POST','/admin/merchant-entry',admin,entry);
assert.deepEqual((await send('GET','/public/merchant-entry',shop)).images,entry);
assert.notEqual((await send('GET','/public/splash',shop)).images.mobile,entry.mobile);
const store=async()=> (await send('GET','/merchant/me',shop)).merchant;
assert.equal((await store()).document_status,'pending');
await post('/deliveries/quote',{pickup:{lat:-12,lng:-55},dropoff:{lat:-12.1,lng:-55.1}},shop,undefined,'',403);
await send('PUT','/merchant/me/address',shop,{cep:'78890000',street:'Rua Teste',number:'1',district:'Centro',city:'Sorriso',state:'MT',lat:-12.5,lng:-55.7});
const files={};
for(const k of ['registration','identity','cnpj','address','storefront']) files[k]=await upload('merchant-documents',shop);
await send('POST','/merchant/me/documents',shop,{cnpj:'11222333000181',files:{...files,identity:files.cnpj}},400);
await send('POST','/files/token',courier,{bucket:'merchant-documents',path:files.identity},403);
await send('POST','/merchant/me/documents',shop,{cnpj:'11222333000181',what_sells:'Pães e bolos',files});
const m=await store();
assert.equal(m.document_status,'in_review');
await send('POST','/admin/merchants/'+m.id+'/decision',admin,{status:'approved',notes:'',revision:m.document_revision});
assert.equal((await store()).document_status,'approved');
await send('POST','/courier/me/documents',courier,{doc_type:'cnh',storage_path:'bad',cnh_expires_at:'2000-01-01'},400);
await send('PATCH','/me',courier,{avatar_path:await upload('avatars',courier)});
for(const doc_type of ['selfie','vehicle_document','cnh']){
  const storage_path=await upload('courier-documents',courier);
  await send('POST','/courier/me/documents',courier,{doc_type,storage_path,cnh_expires_at:doc_type==='cnh'?'2099-01-01':null},201);
}
await send('PUT','/courier/me/vehicle',courier,{brand:'Honda',model:'CG',year:2024,color:'Preta',plate:'ABC1A34'});
await send('PUT','/courier/me/payout-info',courier,{key_type:'cpf',key:'52998224725',holder:'Conta Teste'});
await send('POST','/courier/me/submit-for-review',courier,{});
const c=(await send('GET','/courier/me',courier)).courier;
await send('POST','/admin/couriers/'+c.id+'/decision',admin,{status:'approved'});
assert.equal((await send('GET','/courier/me',courier)).courier.approval_status,'approved');
// Autorização/IDOR/arquivos: lojista sem documentos aprovados não enumera
// motoboys (posição aproximada/offline) sondando lat/lng.
const pendingShop=(await post('/auth/signup',{email:'pending-shop@example.test',password,
  metadata:{role:'merchant',full_name:'Loja Pendente',trade_name:'Loja Pendente'}},null,undefined,'',201)).access_token;
await send('GET','/merchant/couriers-near?lat=-12.5&lng=-55.7',pendingShop,undefined,403);
// avatar_path/logo_path: só arquivo próprio enviado, sem '..' nem inventado.
await send('PATCH','/me',courier,{avatar_path:c.id+'/fake.jpg'},400);
await send('PATCH','/me',courier,{avatar_path:c.id+'/../'+m.id+'/foto.jpg'},400);
await send('PATCH','/merchant/me',shop,{logo_path:m.id+'/fake.jpg'},400);
await send('PATCH','/merchant/me',shop,{logo_path:m.id+'/../'+c.id+'/foto.jpg'},400);
const back={current:'1.3.0',previous:'1.1.1'};
await send('POST','/admin/app-release/rollback',shop,back,403);
await send('POST','/admin/app-release/rollback',admin,back);
assert.equal(await publicVersion(),'1.1.1');
assert.equal((await store()).document_status,'legacy');
assert.equal((await (await fetch(api+'/app-version')).json()).build_id,'stable-previous');
await send('POST','/admin/app-release/rollback',admin,back,409);
console.log('Documentos e reversão OK');

// --- Autorização: equipe, convites, bloqueio e arquivos ---
// Super Admin não se autoexclui pela rota de conta.
await send('DELETE','/me',admin,{confirm:'EXCLUIR'},403);
// Arquivo público servido com nosniff (magic bytes não viram HTML farejado).
const splashFile=await fetch(api+'/files/splash/'+entry.mobile);
assert.equal(splashFile.status,200);
assert.equal(splashFile.headers.get('x-content-type-options'),'nosniff');
// Admin só com 'team' não captura convite de Super Admin renovando/revogando.
const teamInvite=await post('/admin/invites',{email:'team@example.test',full_name:'Equipe Teste',
  permissions:['team'],is_superadmin:false},admin,undefined,'',201);
const teamAccept=await post('/admin/invites/accept',{token:teamInvite.token,password},null,undefined,'',201);
const teamAdmin=teamAccept.access_token;
const superInvite=await post('/admin/invites',{email:'super2@example.test',full_name:'Outro Super',
  permissions:[],is_superadmin:true},admin,undefined,'',201);
await post('/admin/invites/'+superInvite.id+'/renew',{},teamAdmin,undefined,'',403);
await send('DELETE','/admin/invites/'+superInvite.id,teamAdmin,undefined,403);
const normalInvite=await post('/admin/invites',{email:'dash@example.test',full_name:'Painel Teste',
  permissions:['dashboard'],is_superadmin:false},admin,undefined,'',201);
await post('/admin/invites/'+normalInvite.id+'/renew',{},teamAdmin);
// Bloqueio derruba também o access token já emitido.
// CPF distinto do motoboy de teste acima: profiles_cpf_role_uniq é único por perfil.
const blockedData={role:'courier',email:'blocked@example.test',full_name:'Conta Bloqueio',phone:'66999999999',cpf:'11122233396'};
const blockedUser=await post('/admin/people',{password,data:blockedData},admin);
const blockedToken=(await post('/auth/login',{email:blockedData.email,password})).access_token;
await send('GET','/me',blockedToken);
await post('/admin/users/'+blockedUser.id+'/block',{blocked:true,reason:'Teste'},admin);
// GET /me é allowBlocked de propósito (front mostra a tela de conta bloqueada
// com o motivo); qualquer outra rota rejeita o token já emitido com 403.
assert.ok((await send('GET','/me',blockedToken)).profile.blocked_at);
await send('GET','/courier/me',blockedToken,undefined,403);
await post('/admin/users/'+blockedUser.id+'/block',{blocked:false},admin);
// Membro admin desativado perde o acesso com o token já emitido.
await send('PATCH','/admin/members/'+teamAccept.user.id,admin,
  {permissions:['team'],is_superadmin:false,active:false});
await send('GET','/admin/me',teamAdmin,undefined,401);
console.log('Autorização/IDOR/arquivos OK');
