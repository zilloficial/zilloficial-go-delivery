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
const password='Teste123456';
const admin=(await post('/admin/setup',{email:'admin@example.test',code:'setup-test-123',password,full_name:'Super Admin'},null,undefined,'',201)).access_token;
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
  await act('restore');
  await act('ban');
  if(role==='courier') {
    for (const [addr,key] of [[ip,''],['192.0.2.12',device]]) {
      const r=await fetch('http://127.0.0.1:3999/access/check',{headers:{'X-Forwarded-For':addr,'X-GO-Device':key}});
      assert.equal(r.status,403);
    }
  }
  await act('delete',{confirm:'EXCLUIR'});
  const next=await post('/admin/people',{password,data},admin);
  assert.notEqual(next.id,id);
  await login();
}
console.log('Gestão de cadastros OK');

const publicVersion = async () => (await (await fetch('http://127.0.0.1:3999/app-version')).json()).version;
assert.equal(await publicVersion(),'1.0.0');
await post('/admin/app-release/preview',{version:'1.1.1'},admin);
await post('/admin/app-release/publish',{},admin);
assert.equal(await publicVersion(),'1.1.1');
const state=await fetch('http://127.0.0.1:3999/admin/app-release',{headers:{Authorization:'Bearer '+admin}});
assert.equal((await state.json()).release.published_version,'1.1.1');
assert.equal(await publicVersion(),'1.1.1');
await post('/admin/app-release/publish-next',{app_version:'1.2.0'},admin);
assert.equal(await publicVersion(),'1.2.0');
await post('/admin/app-release/publish-next',{app_version:'1.2.0'},admin,undefined,'',409);
