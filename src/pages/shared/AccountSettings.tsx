import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { BellRing, FileText, LogOut, Shield, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert, Button, Card, Field, Input, Sheet } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCapabilities } from '@/hooks/useCapabilities';
import { apiDelete } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { disablePush, enablePush, pushIsOn, pushPermission, pushSupported } from '@/lib/push';
import { cn } from '@/lib/cn';
import { SecuritySettings } from './SecuritySettings';

/** Bloco comum: notificações push, termos, sair, excluir conta. */
export function AccountSettings() {
  const { signOut } = useAuth();
  const { caps } = useCapabilities();
  const nav = useNavigate();
  const location = useLocation();
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  useEffect(() => { void pushIsOn().then(setPushOn); }, []);
  const [delOpen, setDelOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [delErr, setDelErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const togglePush = async () => {
    if (pushBusy || pushOn === null) return;
    setPushBusy(true); setPushMsg(null);
    try {
      if (pushOn) {
        await disablePush();
        setPushOn(false);
        setPushMsg('Notificações desativadas neste dispositivo. Você pode reativar aqui quando quiser.');
        return;
      }
      if (!caps?.push || !caps.vapid_public_key) return setPushMsg('Notificações push ainda não configuradas no servidor.');
      if (!pushSupported()) return setPushMsg('Seu navegador não suporta notificações push. No iPhone, instale o app na tela inicial primeiro.');
      const ok = await enablePush(caps.vapid_public_key);
      setPushOn(ok);
      setPushMsg(ok
        ? 'Notificações ativadas neste dispositivo — inclusive com a tela bloqueada. Se não aparecerem na tela de bloqueio, libere em Configurações do celular › Notificações › GOLEVA › Mostrar na tela de bloqueio.'
        : pushPermission() === 'denied'
          ? 'Permissão negada no aparelho. Libere em Configurações do celular › Notificações › GOLEVA e volte aqui.'
          : 'Não foi possível ativar agora. Tente de novo.');
    } finally { setPushBusy(false); }
  };
  const del = async () => {
    setBusy(true); setDelErr(null);
    try {
      await apiDelete('/me', { confirm });
      await signOut();
      nav('/', { replace: true });
    } catch (e) { setDelErr(errorMessage(e)); }
    setBusy(false);
  };

  return (
    <>
      <SecuritySettings />
      <Card className="mt-6 divide-y divide-black/5 p-2">
        <button onClick={togglePush} disabled={pushBusy || pushOn === null} role="switch" aria-checked={!!pushOn}
          className="flex w-full items-center gap-3 p-3 text-left disabled:opacity-60">
          <BellRing className="h-5 w-5 shrink-0 text-brand-orange" />
          <span className="flex-1">
            <span className="block">Notificações</span>
            <span className="block text-xs text-brand-muted">
              {pushOn === null ? 'Verificando…' : pushOn ? 'Ativadas neste dispositivo, mesmo com a tela bloqueada' : 'Desativadas neste dispositivo'}
            </span>
          </span>
          <span aria-hidden className={cn('relative h-7 w-12 shrink-0 rounded-full transition', pushOn ? 'bg-emerald-500' : 'bg-black/15')}>
            <span className={cn('absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all', pushOn ? 'left-6' : 'left-1')} />
          </span>
        </button>
        <Link to="/termos" state={{ from: location.pathname }} className="flex items-center gap-3 p-3"><FileText className="h-5 w-5 text-brand-muted" />Termos de uso</Link>
        <Link to="/privacidade" state={{ from: location.pathname }} className="flex items-center gap-3 p-3"><Shield className="h-5 w-5 text-brand-muted" />Política de privacidade</Link>
        <button onClick={async () => { await signOut(); nav('/entrar', { replace: true }); }} className="flex w-full items-center gap-3 p-3 text-left"><LogOut className="h-5 w-5 text-brand-muted" />Sair</button>
        <button onClick={() => setDelOpen(true)} className="flex w-full items-center gap-3 p-3 text-left text-red-600"><Trash2 className="h-5 w-5" />Excluir minha conta</button>
      </Card>
      {pushMsg && <div className="mt-3"><Alert tone="gray">{pushMsg}</Alert></div>}
      <Sheet open={delOpen} onClose={() => setDelOpen(false)} title="Excluir conta">
        <p className="text-sm text-brand-muted">Seus dados pessoais e documentos serão apagados e o acesso desativado. Registros financeiros obrigatórios são mantidos sem identificação. Essa ação não pode ser desfeita.</p>
        <Field label='Digite "EXCLUIR" para confirmar' className="mt-4"><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        {delErr && <div className="mt-3"><Alert tone="red">{delErr}</Alert></div>}
        <Button variant="danger" block size="lg" className="mt-4" disabled={confirm !== 'EXCLUIR'} loading={busy} onClick={del}>Excluir definitivamente</Button>
      </Sheet>
    </>
  );
}
