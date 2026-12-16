import { publicUrl, uploadFile } from '@/lib/storage';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '@/lib/api';
import { useAdmin } from '@/hooks/useAdmin';
import { errorMessage } from '@/lib/errors';

type Version = { base: string; head: string; total: number; ready: boolean; url: string;
  changes: { sha: string; message: string }[] };

/** Código (revisão de alterações) e imagens de abertura — seção da aba Versão do app. */
export function CodeAndSplash() {
  const { info, loading } = useAdmin();
  const allowed = info?.active && info.is_superadmin;
  const [data, setData] = useState<Version>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function refresh(target?: Version) {
    if (target && !window.confirm('Liberar ' + target.head.slice(0, 8) + ' para todos os lojistas e motoboys?')) return;
    setBusy(true);
    setNotice('');
    setData(undefined);
    try {
      if (target) {
        await apiPost('/admin/releases', { base: target.base, head: target.head });
        setNotice('Versão aprovada. Aguarde a publicação pela hospedagem.');
      } else {
        setData(await apiGet<Version>('/admin/releases'));
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally { setBusy(false); }
  }
  useEffect(() => { if (allowed) void refresh(); }, [allowed]);
  if (loading) return null;
  if (!allowed) return <p>Área exclusiva do Super Admin.</p>;
  return <div className="max-w-3xl">
    <div className="card space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">Código e abertura</h2>
        <button disabled={busy} onClick={() => refresh()} className="font-semibold text-brand-orange">Consultar alterações</button>
      </div>
      <p className="text-sm text-brand-muted">Revise o que vai mudar para lojistas e motoboys.</p>
      <p role="status">{busy ? 'Aguarde…' : notice}</p>
      {data && <>
        <div className="flex flex-wrap gap-6">
          <p>Aprovada <code>{data.base.slice(0, 8)}</code></p>
          <p>Desenvolvimento <code>{data.head.slice(0, 8)}</code></p>
        </div>
        {data.base === data.head ? <p>Sem alterações pendentes.</p> : !data.ready ?
          <p>Históricos incompatíveis. Sincronize as branches antes de publicar.</p> :
          <>
            <h2 className="font-bold">Alterações pendentes ({data.total})</h2>
            <a className="block underline" href={data.url} target="_blank" rel="noreferrer">Revisar no GitHub</a>
            {data.total > data.changes.length && <p>Exibindo os últimos {data.changes.length} commits.</p>}
            <ul className="max-h-96 divide-y overflow-auto">{data.changes.map(c =>
              <li key={c.sha} className="whitespace-pre-wrap break-words py-3"><code>{c.sha.slice(0, 8)}</code> {c.message}</li>)}</ul>
            <p className="text-sm text-brand-muted">Para liberar a atualização aos usuários, use o botão <strong>Atualizar</strong> acima, nesta mesma aba.</p>
          </>}
      </>}
    </div>
    <SplashEditor />
    <SplashEditor shop />
  </div>;
}

const labels = { mobile: 'Celular', tablet: 'Tablet', desktop: 'Desktop' };
type Slot = keyof typeof labels;
type Images = Record<Slot, string | null>;
function SplashEditor({shop=false}:{shop?:boolean}) {
  const screen=shop?'merchant-entry':'splash';
  const [images, setImages] = useState<Images>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    apiGet<{ images: Partial<Images> }>('/public/'+screen, { auth: false })
      .then(r => setImages({ mobile: null, tablet: null, desktop: null, ...r.images }))
      .catch(() => setMsg('Falha ao carregar as imagens. Reabra o painel.'));
  }, []);
  async function change(slot?: Slot, file?: File) {
    if (!images || busy) return;
    setBusy(true);
    try {
      if (slot && file) {
        setMsg('Enviando…');
        const path = await uploadFile('splash', file.name, file, { compress: false });
        setImages({ ...images, [slot]: path });
        setMsg('Confira a prévia antes de atualizar.');
      } else {
        await apiPost('/admin/'+screen, images);
        setMsg('Imagens publicadas para a próxima abertura do app.');
      }
    } catch (e) { setMsg(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <section className="card mt-6 space-y-4 p-5">
    <h2 className="text-xl font-bold">{shop?'Entrada do lojista':'Abertura geral'}</h2>
    {shop && <p className="text-sm">Aparece no acesso de lojistas e na abertura de uma loja conectada. Sem imagem própria, a abertura usa a arte geral.</p>}
    <p className="text-sm">Use JPG, PNG ou WebP. A atualização das imagens é independente da publicação do código.</p>
    {images && <fieldset disabled={busy} className="grid gap-4 md:grid-cols-3">
      {(Object.keys(labels) as Slot[]).map(slot => {
        const url = publicUrl('splash', images[slot]);
        return <div key={slot} className="min-w-0 space-y-2">
          <strong>{labels[slot]}</strong>
          <div className="grid h-44 place-items-center rounded-xl bg-black text-sm text-white">
            {url ? <img className="h-44 w-full object-contain" src={url} alt={labels[slot]} /> : 'Abertura padrão'}
          </div>
          <input aria-label={labels[slot]} type="file" className="w-full text-sm text-brand-muted file:mr-3 file:cursor-pointer file:rounded-xl file:border-0 file:bg-brand-orangeSoft file:px-3 file:py-2 file:text-sm file:font-semibold file:text-brand-orangeDeep" accept="image/jpeg,image/png,image/webp"
            onChange={e => { const file = e.target.files?.[0]; if (file) void change(slot, file); e.target.value = ''; }} />
          {url && <button className="text-sm underline" onClick={() => { setImages({ ...images, [slot]: null }); setMsg('Clique em Atualizar imagens para confirmar.'); }}>Restaurar padrão</button>}
        </div>;
      })}
    </fieldset>}
    <p role="status" className="text-sm">{msg}</p>
    <button disabled={!images || busy} onClick={() => change()} className="btn-primary">{shop?'Atualizar entrada do lojista':'Atualizar imagens'}</button>
  </section>;
}
