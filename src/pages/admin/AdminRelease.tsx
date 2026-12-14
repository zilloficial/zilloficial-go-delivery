import { useCallback, useEffect, useState } from 'react';
import { Rocket } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { dateTime } from '@/lib/format';
import { APP_VERSION, compareVersions, isValidVersion } from '@/lib/version';
import { AdminPage } from './AdminLayout';

interface ReleaseState {
  published_version: string;
  published_notes: string | null;
  published_by_name: string | null;
  published_at: string | null;
  preview_version: string | null;
  preview_notes: string | null;
  preview_by_name: string | null;
  preview_updated_at: string | null;
  updated_at: string;
}

/**
 * Versão do aplicativo: prepara a próxima versão (só a equipe vê) e libera
 * aos usuários no botão "Publicar versão". Publicar é o que faz o aviso
 * "Nova versão disponível" aparecer para lojistas e motoboys.
 */
export function AdminRelease() {
  const [state, setState] = useState<ReleaseState | null>(null);
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'publish' | 'clear' | null>(null);

  const apply = useCallback((r: ReleaseState) => {
    setState(r);
    setVersion(r.preview_version ?? '');
    setNotes(r.preview_notes ?? '');
  }, []);

  useEffect(() => {
    apiGet<{ release: ReleaseState }>('/admin/app-release')
      .then((r) => apply(r.release))
      .catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, [apply]);

  const savePreview = async () => {
    if (!isValidVersion(version.trim())) {
      setMsg({ tone: 'red', text: 'Informe a versão no formato x.y.z (ex.: 1.1.0).' });
      return;
    }
    setBusy('save'); setMsg(null);
    try {
      const r = await apiPost<{ release: ReleaseState }>('/admin/app-release/preview', {
        version: version.trim(), notes: notes.trim() || null,
      });
      apply(r.release);
      setMsg({ tone: 'green', text: `Versão ${r.release.preview_version} em preparação. Os usuários ainda não foram avisados.` });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const clearPreview = async () => {
    setBusy('clear'); setMsg(null);
    try {
      const r = await apiPost<{ release: ReleaseState }>('/admin/app-release/preview', { version: null });
      apply(r.release);
      setMsg({ tone: 'green', text: 'Preparação descartada.' });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const publish = async () => {
    if (!state?.preview_version) return;
    if (!confirm(`Publicar a versão ${state.preview_version}? Lojistas e motoboys serão avisados para atualizar.`)) return;
    setBusy('publish'); setMsg(null);
    try {
      const r = await apiPost<{ release: ReleaseState }>('/admin/app-release/publish');
      apply(r.release);
      setMsg({ tone: 'green', text: `Versão ${r.release.published_version} publicada. O aviso de atualização já está valendo.` });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(null);
  };

  const previewMatchesBuild = state?.preview_version === APP_VERSION;
  const buildAhead = state ? compareVersions(APP_VERSION, state.published_version) > 0 : false;

  return (
    <AdminPage title="Versão do aplicativo" subtitle="Confira as modificações antes e só libere aos usuários quando clicar em publicar.">
      {!state && !msg ? <Skeleton className="h-64 max-w-2xl" /> : (
        <div className="max-w-2xl space-y-4">
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

          <div className="card space-y-2 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold">Publicada para os usuários</h2>
              <Badge tone="green">v{state?.published_version ?? '—'}</Badge>
            </div>
            {state?.published_notes && <p className="text-sm text-brand-muted">{state.published_notes}</p>}
            <p className="text-xs text-brand-muted">
              {state?.published_at
                ? `Publicada em ${dateTime(state.published_at)}${state.published_by_name ? ` por ${state.published_by_name}` : ''}.`
                : 'Ainda sem registro de publicação.'}
              {' '}Este painel está rodando a v{APP_VERSION}.
            </p>
            {buildAhead && !state?.preview_version && (
              <Alert>Este painel já está numa versão mais nova (v{APP_VERSION}) que a publicada. Prepare essa versão abaixo e publique quando estiver tudo conferido.</Alert>
            )}
          </div>

          <div className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold">Próxima versão (em preparação)</h2>
              {state?.preview_version
                ? <Badge tone="orange">v{state.preview_version} · só a equipe vê</Badge>
                : <Badge tone="gray">nenhuma</Badge>}
            </div>
            {state?.preview_version && (
              <p className="text-xs text-brand-muted">
                Salva{state.preview_updated_at ? ` em ${dateTime(state.preview_updated_at)}` : ''}
                {state.preview_by_name ? ` por ${state.preview_by_name}` : ''}.
                {previewMatchesBuild
                  ? ' É a mesma versão deste painel: o que você está vendo é o que será liberado.'
                  : ` Atenção: este painel roda a v${APP_VERSION}; confira se a versão preparada é a que foi implantada.`}
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
              <Field label="Versão" hint="Formato x.y.z">
                <Input value={version} onChange={(e) => setVersion(e.target.value.replace(/[^0-9.]/g, ''))}
                  placeholder={buildAhead ? APP_VERSION : '1.1.0'} inputMode="decimal" className="font-mono" />
              </Field>
              <Field label="Notas da versão" hint="Aparecem no aviso de atualização">
                <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000}
                  placeholder="Ex.: Melhorias na tela de entregas e correções." />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" loading={busy === 'save'} disabled={!version.trim() || busy !== null} onClick={savePreview}>
                Salvar preparação
              </Button>
              {state?.preview_version && (
                <Button variant="ghost" loading={busy === 'clear'} disabled={busy !== null} onClick={clearPreview}>
                  Descartar preparação
                </Button>
              )}
              <span className="flex-1" />
              <Button loading={busy === 'publish'} disabled={!state?.preview_version || busy !== null} onClick={publish}>
                <Rocket className="h-4 w-4" />Publicar versão
              </Button>
            </div>
            <p className="text-xs text-brand-muted">
              Publicar libera o aviso "Nova versão disponível" para lojistas e motoboys e ativa as
              funcionalidades da nova versão. O código em si continua sendo implantado pelo deploy:
              prepare e publique a mesma versão que foi implantada.
            </p>
          </div>
        </div>
      )}
    </AdminPage>
  );
}
