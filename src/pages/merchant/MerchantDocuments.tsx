import {useState} from 'react';
import {Link} from 'react-router-dom';
import {Alert, Button, Field, Input, Textarea} from '@/components/ui';
import {uploadFile} from '@/lib/storage';
import {apiPost} from '@/lib/api';
import {isValidCNPJ,maskCNPJ,onlyDigits} from '@/lib/format';
import {CnpjLookup} from '@/components/CnpjLookup';
import type {Merchant} from '@/hooks/useMerchant';

const labels={registration:'Certificado CCMEI ou contrato social',cnpj:'Cartão CNPJ',address:'Comprovante de endereço da loja',identity:'RG ou CNH do responsável',storefront:'Foto da fachada da loja'};
export function MerchantDocuments({shop,hasAddress,reload}:{shop:Merchant;hasAddress:boolean;reload:()=>void}){
  const [cnpj,setCnpj]=useState(maskCNPJ(shop.cnpj??''));
  const [whatSells,setWhatSells]=useState(shop.what_sells??'');
  const [files,setFiles]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  async function upload(key:string,file:File){
    setBusy(key);setError('');
    setFiles(prev=>({...prev,[key]:''}));
    try{
      if(file.size>10*1024*1024) throw new Error('Tamanho máximo de 10 MB por arquivo.');
      const path=await uploadFile('merchant-documents',file.name,file,{compress:false});
      setFiles(prev=>({...prev,[key]:path}));
    }catch(e){setError(e instanceof Error?e.message:'Erro de envio.');}finally{setBusy('');}
  }
  async function send(){
    setBusy('submit');setError('');
    try{await apiPost('/merchant/me/documents',{cnpj:onlyDigits(cnpj),what_sells:whatSells.trim(),files});reload();}
    catch(e){setError(e instanceof Error?e.message:'Falha ao solicitar análise.');}finally{setBusy('');}
  }
  return <section className="card my-5 space-y-4 p-5 md:p-7">
    <h2 className="text-lg font-bold">Documentos da loja</h2>
    {shop.document_status==='in_review'?<>
      <Alert>Recebemos os documentos. Aguarde a aprovação para chamar um motoboy.</Alert>
      <Button block variant="outline" onClick={reload}>Consultar análise</Button>
    </>:<>
      {shop.document_notes && <Alert tone="red">Reenvie os documentos. {shop.document_notes}</Alert>}
      <p className="text-sm text-brand-muted">Envie uma imagem legível ou um PDF de até 10 MB por documento e uma foto da fachada da loja. Apenas você e a equipe autorizada têm acesso.</p>
      {!hasAddress && <Link className="block font-bold text-brand-orange" to="/lojista/perfil">Cadastrar endereço de coleta</Link>}
      <Field label="CNPJ" error={cnpj&&!isValidCNPJ(cnpj)?'CNPJ inválido':undefined}><Input inputMode="numeric" placeholder="00.000.000/0000-00" value={cnpj} onChange={e=>setCnpj(maskCNPJ(e.target.value))}/></Field>
      <CnpjLookup cnpj={cnpj} onFound={()=>undefined}/>
      <Field label="O que a loja vende" hint="Ex.: lanches, pizzas e bebidas; roupas femininas; ração e acessórios pet"><Textarea value={whatSells} maxLength={300} rows={2} onChange={e=>setWhatSells(e.target.value)}/></Field>
      {Object.entries(labels).map(([key,label])=><label key={key} className="block rounded-xl border p-3 text-sm font-semibold">
        {label}<span className="mt-1 block text-brand-orange">{busy===key?'Enviando…':files[key]?'Enviado · substituir':'Selecionar arquivo'}</span>
        <input className="sr-only" type="file" disabled={!!busy} accept={key==='storefront'?'image/jpeg,image/png,image/webp':'image/jpeg,image/png,image/webp,application/pdf'} onChange={e=>{const file=e.target.files?.[0];if(file)void upload(key,file);e.target.value='';}}/>
      </label>)}
      {error&&<Alert tone="red">{error}</Alert>}
      {(()=>{const falta=[!hasAddress&&'endereço de coleta',!isValidCNPJ(cnpj)&&'CNPJ válido',whatSells.trim().length<3&&'o que a loja vende',...Object.entries(labels).filter(([k])=>!files[k]).map(([,l])=>l)].filter(Boolean) as string[];
        return falta.length?<p className="text-sm text-brand-muted">Para enviar, falta: {falta.join(' · ')}.</p>:null;})()}
      <Button block loading={busy==='submit'} disabled={!!busy||!hasAddress||!isValidCNPJ(cnpj)||whatSells.trim().length<3||!Object.keys(labels).every(k=>files[k])} onClick={send}>Enviar para análise</Button>
    </>}
  </section>;
}
