import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, FileText, LogOut, Shield, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert, Button, Card, Field, Input, Sheet } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCapabilities } from '@/hooks/useCapabilities';
import { callFunction } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { enablePush, pushSupported } from '@/lib/push';

/** Bloco comum: notificações push, termos, sair, excluir conta. */
export function AccountSettings() {
  const { profile, signOut } = useAuth();
  const { caps } = useCapabilities();
  const nav = useNavigate();
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [delOpen, setDelOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [delErr, setDelErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const push = async () => {
    if (!caps?.push || !caps.vapid_public_key) return setPushMsg('Notificações push ainda não configuradas no servidor.');
    if (!pushSupported()) return setPushMsg('Seu navegador não suporta notificações push. No iPhone, instale o app na tela inicial primeiro.');
    const ok = await enablePush(profile!.id, caps.vapid_public_key);
    setPushMsg(ok ? 'Notificações ativadas neste dispositivo.' : 'Permissão negada. Libere nas configurações do navegador.');
  };
  const del = async () => {
    setBusy(true); setDelErr(null);
    try {
      await callFunction('delete-account', { confirm });
      await signOut();
      nav('/', { replace: true });
    } catch (e) { setDelErr(errorMessage(e)); }
    setBusy(false);
  };

  return (
    <>
      <Card className="mt-4 divide-y divide-black/5 p-2">
        <button onClick={push} className="flex w-full items-center gap-3 p-3 text-left"><BellRing className="h-5 w-5 text-brand-orange" />Ativar notificações push</button>
        <Link to="/termos" className="flex items-center gap-3 p-3"><FileText className="h-5 w-5 text-brand-muted" />Termos de uso</Link>
        <Link to="/privacidade" className="flex items-center gap-3 p-3"><Shield className="h-5 w-5 text-brand-muted" />Política de privacidade</Link>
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
