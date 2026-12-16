import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { AuthLayout, PasswordInput } from '../public/Auth';
import { Alert, Button, Field, Input, Spinner } from '@/components/ui';
import { apiGet, apiPost, type TokenPair } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidEmail, passwordIssues } from '@/lib/format';
import { useAuth } from '@/context/AuthProvider';
import { PERM_LABEL, type AdminPerm } from '@/hooks/useAdmin';

type AuthRes = TokenPair & { user?: { id: string; email?: string | null } };

/**
 * Primeiro acesso do superadmin: e-mail definido no servidor (SUPERADMIN_EMAIL)
 * + código de ativação (SUPERADMIN_SETUP_CODE). A senha é criada aqui.
 * Disponível só enquanto não existir um superadmin.
 */
export function AdminFirstAccess() {
  const nav = useNavigate();
  const { signInWithTokens } = useAuth();
  const [setup, setSetup] = useState<{ configured: boolean; mode: 'create' | 'reset' } | null>(null);
  const reset = setup?.mode === 'reset';
  const [f, setF] = useState({ email: '', code: '', full_name: '', password: '', confirm: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { apiGet<{ configured?: boolean; available: boolean; mode?: 'create' | 'reset' }>('/admin/setup', { auth: false }).then((r) => setSetup({ configured: r.configured ?? r.available, mode: r.mode ?? 'create' })).catch(() => setSetup({ configured: false, mode: 'create' })); }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValidEmail(f.email)) return setErr('Informe um e-mail válido');
    if (f.code.trim().length < 6) return setErr('Informe o código de ativação');
    if (!reset && f.full_name.trim().split(/\s+/).length < 2) return setErr('Informe nome e sobrenome');
    const issue = passwordIssues(f.password);
    if (issue) return setErr(issue);
    if (f.password !== f.confirm) return setErr('As senhas não conferem');
    setBusy(true); setErr(null);
    try {
      const res = await apiPost<AuthRes>('/admin/setup', { email: f.email.trim().toLowerCase(), code: f.code.trim(), full_name: reset ? undefined : f.full_name.trim(), password: f.password }, { auth: false });
      await signInWithTokens(res);
      nav('/admin', { replace: true });
    } catch (x) { setErr(errorMessage(x)); }
    setBusy(false);
  };

  return (
    <AuthLayout title={reset ? 'Redefinir senha do superadmin' : 'Primeiro acesso'} subtitle={reset ? 'Use o código de ativação do servidor para criar uma nova senha.' : 'Ative o painel da GO Delivery e crie sua senha de superadmin.'} back="/entrar">
      {setup === null ? <Spinner className="mx-auto" /> : !setup.configured ? (
        <div className="space-y-4">
          <Alert tone="gray">O acesso do superadmin ainda não foi configurado no servidor (SUPERADMIN_EMAIL e SUPERADMIN_SETUP_CODE).</Alert>
          <Link to="/entrar"><Button block size="lg">Ir para o login</Button></Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="E-mail do superadmin"><Input type="email" autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Código de ativação" hint="O mesmo valor de SUPERADMIN_SETUP_CODE configurado no servidor">
            <Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} autoComplete="one-time-code" />
          </Field>
          {!reset && <Field label="Seu nome"><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} autoComplete="name" /></Field>}
          <Field label={reset ? 'Nova senha' : 'Crie sua senha'} hint="Mínimo 10 caracteres, com letras e números"><PasswordInput value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field>
          <Field label="Confirme a senha"><PasswordInput value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} autoComplete="new-password" /></Field>
          {err && <Alert tone="red">{err}</Alert>}
          <Button type="submit" size="lg" block loading={busy}><ShieldCheck className="h-5 w-5" />{reset ? 'Salvar nova senha e entrar' : 'Ativar painel'}</Button>
        </form>
      )}
    </AuthLayout>
  );
}

/** Link de convite da equipe: a pessoa define a própria senha e entra no painel. */
export function AdminAcceptInvite() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const { signInWithTokens } = useAuth();
  const [invite, setInvite] = useState<{ email: string; full_name: string; is_superadmin: boolean; permissions: AdminPerm[] } | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiGet<{ invite: typeof invite }>(`/admin/invites/by-token/${encodeURIComponent(token)}`, { auth: false })
      .then((r) => setInvite(r.invite)).catch((e) => setLoadErr(errorMessage(e)));
  }, [token]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const issue = passwordIssues(password);
    if (issue) return setErr(issue);
    if (password !== confirm) return setErr('As senhas não conferem');
    setBusy(true); setErr(null);
    try {
      const res = await apiPost<AuthRes>('/admin/invites/accept', { token, password }, { auth: false });
      await signInWithTokens(res);
      nav('/admin', { replace: true });
    } catch (x) { setErr(errorMessage(x)); }
    setBusy(false);
  };
  return (
    <AuthLayout title="Convite da equipe" back="/entrar">
      {loadErr ? <Alert tone="red">{loadErr}</Alert> : !invite ? <Spinner className="mx-auto" /> : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="rounded-2xl bg-brand-bg p-4 text-sm">
            <p className="font-semibold">Olá, {invite.full_name}!</p>
            <p className="text-brand-muted">Acesso para {invite.email}</p>
            <p className="mt-2 text-xs text-brand-muted">{invite.is_superadmin ? 'Superadmin: acesso total.' : `Áreas: ${invite.permissions.map((p) => PERM_LABEL[p]).join(', ')}`}</p>
          </div>
          <Field label="Crie sua senha" hint="Mínimo 10 caracteres, com letras e números"><PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
          <Field label="Confirme a senha"><PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></Field>
          {err && <Alert tone="red">{err}</Alert>}
          <Button type="submit" size="lg" block loading={busy}><KeyRound className="h-5 w-5" />Criar senha e entrar</Button>
        </form>
      )}
    </AuthLayout>
  );
}
