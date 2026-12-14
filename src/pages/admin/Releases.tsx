import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '@/lib/api';
import { useAdmin } from '@/hooks/useAdmin';
import { AdminPage } from './AdminLayout';

type Version = { base: string; head: string; total: number; ready: boolean; url: string;
  changes: { sha: string; message: string }[] };

export default function Releases() {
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
      setNotice(e instanceof Error ? e.message : 'Falha na consulta. Verifique a versão aprovada.');
    } finally { setBusy(false); }
  }
  useEffect(() => { if (allowed) void refresh(); }, [allowed]);
  if (loading) return null;
  if (!allowed) return <p>Área exclusiva do Super Admin.</p>;
  return <AdminPage title="Atualizações" subtitle="Revise o que vai mudar para lojistas e motoboys."
    actions={<button disabled={busy} onClick={() => refresh()} className="font-semibold text-brand-orange">Consultar alterações</button>}>
    <div className="card space-y-4 p-5">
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
            <button disabled={busy} className="w-full rounded-xl bg-brand-orange px-5 py-3 font-bold text-white md:w-auto"
              onClick={() => refresh(data)}>Atualizar para todos</button>
          </>}
      </>}
    </div>
  </AdminPage>;
}
