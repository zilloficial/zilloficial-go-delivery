import { useAdmin } from '@/hooks/useAdmin';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, RefreshCw } from 'lucide-react';
import { usePreviewMode } from '@/hooks/useAppVersion';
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
  const navigate = useNavigate();
  const preview = usePreviewMode();
  const seePreview = () => { preview.enable(); navigate('/admin'); };
  const rollback=async()=>{
    if (!state?.previous_version || !confirm('Voltar para v'+state.previous_version+'? Isso restaura as regras e telas controladas por versão. A hospedagem e os dados não serão restaurados.')) return;
    setBusy(true);
    try {
      const r=await apiPost<{release:ReleaseState}>('/admin/app-release/rollback',{current:state.published_version,previous:state.previous_version});
      preview.disable();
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
      preview.disable();
      setState(r.release);
      setMsg({ tone: 'green', text: `Atualizado! Versão ${r.release.published_version} publicada para os usuários.` });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <AdminPage title="Versão do aplicativo" subtitle="Confira as modificações e, quando estiver tudo certo, clique em atualizar.">
      {!state && !msg ? <Skeleton className="h-48 max-w-3xl" /> : (
        <div className="max-w-3xl space-y-4">
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <div className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold">Versão dos usuários</h2>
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
                {preview.active ? (
                  <>
                    <Alert>Você está em prévia: as mudanças novas aparecem só para você, no seu perfil. Lojistas e motoboys continuam na versão publicada. Navegue pelo painel e pelas telas públicas para conferir; a faixa "Prévia" fica na tela até você sair ou publicar.</Alert>
                    <Button size="lg" block variant="outline" disabled={busy} onClick={preview.disable}>
                      <EyeOff className="h-5 w-5" />Sair da prévia
                    </Button>
                  </>
                ) : (
                  <Button size="lg" block variant="outline" disabled={busy} onClick={seePreview}>
                    <Eye className="h-5 w-5" />Ver prévia
                  </Button>
                )}
                <p className="text-xs text-brand-muted">
                  "Ver prévia" mostra as mudanças novas só no seu perfil de Super Admin, antes de publicar. Nada muda para lojistas e motoboys até você clicar em Atualizar.
                </p>
                <Button size="lg" block loading={busy} disabled={busy} onClick={update}>
                  <RefreshCw className="h-5 w-5" />Atualizar
                </Button>
                <p className="text-xs text-brand-muted">
                  {(state.pending_count ?? 1) > 1
                    ? `Há ${state.pending_count} atualizações disponíveis. `
                    : 'Há uma atualização disponível. '}
                  Um clique publica e avisa lojistas e motoboys para atualizarem.
                </p>
              </>
            ) : (
              <p className="text-xs text-brand-muted">Nenhuma atualização disponível no momento.</p>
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
