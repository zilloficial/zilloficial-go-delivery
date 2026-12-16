import { useAdmin } from '@/hooks/useAdmin';
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Skeleton } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { dateTime } from '@/lib/format';
import { APP_VERSION, BUILD_ID, hasUpdateAvailable } from '@/lib/version';
import { AdminPage } from './AdminLayout';
import { CodeAndSplash } from './Releases';

interface ReleaseState {
  previous_version: string | null;
  published_version: string;
  published_build_id: string | null;
  published_by_name: string | null;
  published_at: string | null;
  update_available?: boolean;
  pending_count?: number;
}

/**
 * Versão do aplicativo: um botão só, e ele só aparece quando há
 * atualização disponível (a versão deste painel é maior que a dos
 * usuários). Clicou em "Atualizar", a versão implantada é publicada na
 * hora e os usuários recebem o aviso. Sem campo de versão, sem notas,
 * sem preparação.
 */
export function AdminRelease() {
  const [state, setState] = useState<ReleaseState | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<{ release: ReleaseState }>(
      `/admin/app-release?app_version=${encodeURIComponent(APP_VERSION)}&build_id=${encodeURIComponent(BUILD_ID)}`,
    )
      .then((r) => setState(r.release))
      .catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);

  const {info}=useAdmin();
  const rollback=async()=>{
    if (!state?.previous_version || !confirm('Voltar para v'+state.previous_version+'? Isso restaura as regras e telas controladas por versão. A hospedagem e os dados não serão restaurados.')) return;
    setBusy(true);
    try {
      const r=await apiPost<{release:ReleaseState}>('/admin/app-release/rollback',{current:state.published_version,previous:state.previous_version});
      setState(r.release); setMsg({tone:'green',text:'Versão restaurada para v'+r.release.published_version});
    } catch(e) {setMsg({tone:'red',text:errorMessage(e)});} finally {setBusy(false);}
  };
  const update = async () => {
    if (!confirm('Atualizar para todos? A primeira publicação da 1.3.0 exige nova documentação de todas as lojas e motoboys.')) return;
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ release: ReleaseState }>('/admin/app-release/publish-next', {
        app_version: APP_VERSION,
        build_id: BUILD_ID,
      });
      setState(r.release);
      setMsg({ tone: 'green', text: `Publicado! Versão ${r.release.published_version} liberada — agora lojistas e motoboys veem o botão Atualizar.` });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <AdminPage title="Versão do aplicativo" subtitle="A atualização só aparece para lojistas e motoboys depois que você publicar aqui.">
      {!state && !msg ? <Skeleton className="h-48 max-w-3xl" /> : (
        <div className="max-w-3xl space-y-4">
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <div className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold">Versão liberada para todos</h2>
              <Badge tone="green">v{state?.published_version ?? '—'}</Badge>
            </div>
            <p className="text-xs text-brand-muted">
              {state?.published_at
                ? `Atualizada em ${dateTime(state.published_at)}${state.published_by_name ? ` por ${state.published_by_name}` : ''}.`
                : 'Ainda sem registro de atualização.'}
              {' '}O código implantado é a base v{APP_VERSION}
              {state?.published_version && state.published_version !== APP_VERSION
                ? ` — o número dos usuários (v${state.published_version}) sobe sozinho a cada clique em Atualizar, então ele ficar à frente da base é normal e não quer dizer build velho.`
                : '.'}
            </p>
            {!info?.is_superadmin ? <p>Somente o Super Admin pode publicar uma atualização.</p> : state && (state.update_available ?? hasUpdateAvailable(
              { version: state.published_version, build_id: state.published_build_id },
            )) ? (
              <>
                {APP_VERSION === '1.3.0' && <Alert>Na primeira ativação da 1.3.0, todos os lojistas e motoboys deverão enviar os documentos para aprovação antes de novas entregas. As entregas em andamento podem ser concluídas.</Alert>}
                {APP_VERSION === '1.2.0' && <div className="rounded-xl bg-brand-bg p-4 text-sm">
                  <h3 className="font-bold">Novidades da versão 1.2.0</h3>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    <li>Cadastro e edição de lojas e motoboys no Super Admin.</li>
                    <li>Suspensão com prazo, banimento, reativação e exclusão.</li>
                    <li>Imagens de abertura por dispositivo e instalação nas boas-vindas.</li>
                  </ul>
                </div>}
                <p className="text-sm font-semibold">Nova versão aguardando sua publicação</p>
                <Button size="lg" block loading={busy} disabled={busy} onClick={update}>
                  <RefreshCw className="h-5 w-5" />Publicar atualização para todos
                </Button>
                <p className="text-xs text-brand-muted">
                  {(state.pending_count ?? 1) > 1
                    ? `Há ${state.pending_count} atualizações aguardando. `
                    : 'Há uma atualização aguardando. '}
                  Enquanto você não publicar, nenhum lojista ou motoboy vê botão ou aviso de atualizar. Publicou, aí sim aparece o botão Atualizar para eles.
                </p>
              </>
            ) : (
              <p className="text-xs text-brand-muted">Nenhuma versão nova aguardando publicação. Todos estão na versão liberada.</p>
            )}
            {info?.is_superadmin && state?.previous_version && <div className="space-y-2 border-t pt-4">
              <Button variant="outline" block disabled={busy} onClick={rollback}>Voltar à versão anterior · v{state.previous_version}</Button>
              <p className="text-xs text-brand-muted">Restaura as regras e telas controladas por versão. Não desfaz implantações, entregas ou alterações no banco.</p>
            </div>}
          </div>
        </div>
      )}
      <div className="mt-6"><CodeAndSplash /></div>
    </AdminPage>
  );
}
