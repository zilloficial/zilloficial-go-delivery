import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, MailCheck } from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import { Alert, Button, Field, Input } from '@/components/ui';
import { homeFor, useAuth } from '@/context/AuthProvider';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errors';
import { isValidEmail, passwordIssues } from '@/lib/format';

export function AuthLayout({ title, subtitle, children, back = '/boas-vindas' }: { title: string; subtitle?: string; children: ReactNode; back?: string }) {
  return (
    <div className="min-h-dvh bg-white">
      <div className="mx-auto max-w-md px-6 pb-10 pt-5 safe-top">
        <div className="flex items-center justify-between">
          <Link to={back} className="grid h-11 w-11 place-items-center rounded-2xl bg-brand-bg" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></Link>
          <Logo size={28} />
          <span className="w-11" />
        </div>
        <h1 className="mt-8 text-3xl font-extrabold">{title}</h1>
        {subtitle && <p className="mt-1.5 text-brand-muted">{subtitle}</p>}
        <div className="mt-7">{children}</div>
      </div>
    </div>
  );
}

export function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input type={show ? 'text' : 'password'} {...props} className="pr-12" />
      <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-3 top-3 text-brand-muted" aria-label="Mostrar senha">
        {show ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
      </button>
    </div>
  );
}

export function Login() {
  const { signIn, session, profile } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (session && profile) return <Navigate to={loc.state?.from ?? homeFor(profile.role)} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isValidEmail(email)) return setError('Informe um e-mail válido');
    if (password.length < 8) return setError('Senha inválida');
    setLoading(true);
    try {
      await signIn(email, password);
      nav('/app', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title="Bem-vindo de volta" subtitle="Entre para continuar suas entregas.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="E-mail"><Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@email.com" /></Field>
        <Field label="Senha"><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Sua senha" /></Field>
        <div className="text-right"><Link to="/recuperar-senha" className="text-sm font-semibold text-brand-orange">Esqueci minha senha</Link></div>
        {error && <Alert tone="red">{error}</Alert>}
        <Button type="submit" size="lg" block loading={loading}>Entrar</Button>
      </form>
      <p className="mt-8 text-center text-sm text-brand-muted">Ainda não tem conta? <Link to="/boas-vindas" className="font-semibold text-brand-orange">Cadastre-se</Link></p>
    </AuthLayout>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValidEmail(email)) return setError('Informe um e-mail válido');
    setLoading(true); setError(null);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: `${location.origin}/nova-senha` });
    setLoading(false);
    // não revela se o e-mail existe
    if (error && /rate/i.test(error.message)) setError('Muitas solicitações. Aguarde alguns minutos.');
    else setSent(true);
  };
  return (
    <AuthLayout title="Recuperar senha" subtitle="Enviaremos um link para você criar uma nova senha." back="/entrar">
      {sent ? (
        <div className="text-center">
          <MailCheck className="mx-auto h-14 w-14 text-brand-orange" />
          <p className="mt-4 font-semibold">Verifique seu e-mail</p>
          <p className="mt-1 text-sm text-brand-muted">Se houver uma conta com {email}, você receberá o link em instantes.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="E-mail"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          {error && <Alert tone="red">{error}</Alert>}
          <Button type="submit" size="lg" block loading={loading}>Enviar link</Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPassword() {
  const nav = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const issue = passwordIssues(password);
    if (issue) return setError(issue);
    if (password !== confirm) return setError('As senhas não conferem');
    setLoading(true);
    const { error } = await supabase.auth.updateUser({ password });
    setLoading(false);
    if (error) return setError(errorMessage(error));
    nav('/app', { replace: true });
  };
  return (
    <AuthLayout title="Nova senha" subtitle="Crie uma senha com letras e números." back="/entrar">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Nova senha"><PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Confirmar senha"><PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></Field>
        {error && <Alert tone="red">{error}</Alert>}
        <Button type="submit" size="lg" block loading={loading}>Salvar nova senha</Button>
      </form>
    </AuthLayout>
  );
}

export function CheckEmail() {
  const loc = useLocation() as { state?: { email?: string } };
  return (
    <AuthLayout title="Cadastro concluído!" back="/entrar">
      <div className="text-center">
        <Mascot float className="mx-auto h-56" />
        <p className="mt-4 font-semibold">Confirme seu e-mail para ativar a conta</p>
        <p className="mt-1 text-sm text-brand-muted">Enviamos um link de confirmação para {loc.state?.email ?? 'o seu e-mail'}. Depois é só entrar.</p>
        <Link to="/entrar"><Button size="lg" block className="mt-8">Ir para o login</Button></Link>
      </div>
    </AuthLayout>
  );
}

export function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center bg-white p-6 text-center">
      <div>
        <Mascot float className="mx-auto h-56" />
        <p className="mt-6 font-display text-6xl font-extrabold text-gradient">404</p>
        <h1 className="mt-2 text-xl font-bold">Essa rota não existe</h1>
        <p className="mt-1 text-sm text-brand-muted">Parece que o endereço está errado.</p>
        <Link to="/app"><Button className="mt-6">Voltar ao início</Button></Link>
      </div>
    </div>
  );
}
