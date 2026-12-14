import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Skeleton } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { dateTime } from '@/lib/format';
import { APP_VERSION } from '@/lib/version';
import { AdminPage } from './AdminLayout';

interface ReleaseState {
  published_version: string;
  published_by_name: string | null;
  published_at: string | null;
}

/**
 * Versão do aplicativo: um botão só. Clicou em "Atualizar", a próxima
 * versão é calculada e publicada na hora (o número sobe sozinho) e os
 * usuários recebem o aviso de atualização. Sem campo de versão, sem
 * notas, sem preparação.
 */
export function AdminRelease() {
  const [state, setState] = useState<ReleaseState | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<{ release: ReleaseState }>('/admin/app-release')
      .then((r) => setState(r.release))
      .catch((e) => setMsg({ tone: 'red', text: errorMessage(e) }));
  }, []);

  const update = async () => {
    if (!confirm('Atualizar o aplicativo para todos os usuários agora?')) return;
    setBusy(true); setMsg(null);
    try {
      const r = await apiPost<{ release: ReleaseState }>('/admin/app-release/publish-next', {
        app_version: APP_VERSION,
      });
      setState(r.release);
      setMsg({ tone: 'green', text: `Atualizado! Versão ${r.release.published_version} publicada para os usuários.` });
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <AdminPage title="Versão do aplicativo" subtitle="Confira as modificações e, quando estiver tudo certo, clique em atualizar.">
      {!state && !msg ? <Skeleton className="h-48 max-w-2xl" /> : (
        <div className="max-w-2xl space-y-4">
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
              {' '}Este painel está rodando a v{APP_VERSION}.
            </p>
            <Button size="lg" block loading={busy} disabled={busy || !state} onClick={update}>
              <RefreshCw className="h-5 w-5" />Atualizar
            </Button>
            <p className="text-xs text-brand-muted">
              Um clique publica a próxima versão (o número sobe sozinho) e avisa lojistas e
              motoboys para atualizarem.
            </p>
          </div>
        </div>
      )}
    </AdminPage>
  );
}
