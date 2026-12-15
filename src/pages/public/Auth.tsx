import {useEffect} from 'react';
import {useFeatureReleased} from '@/hooks/useAppVersion';
import {apiGet} from '@/lib/api';
import {publicUrl} from '@/lib/storage';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, MailCheck } from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import { Alert, Button, Field, Input } from '@/components/ui';
import { homeFor, useAuth } from '@/context/AuthProvider';
import { apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidEmail, passwordIssues } from '@/lib/format';

export function AuthLayout({ title, subtitle, children, back = '/boas-vindas' }: { title: string; subtitle?: string; children: ReactNode; back?: string }) {
  return (
    <div className="min-h-dvh bg-white">
      <div className="mx-auto max-w-md px-6 pb-10 pt-5 safe-top">
        <div className="relative overflow-hidden rounded-[2rem] bg-brand-black p-5 text-white">
          <div aria-hidden className="absolute -right-8 -top-12 h-36 w-36 rounded-full bg-brand-orange/30 blur-2xl" />
          <div className="relative flex items-center justify-between">
            <Link to={back} className="grid h-11 w-11 place-items-center rounded-2xl bg-white/10" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></Link>
            <Logo size={28} dark />
            <span className="w-11" />
          </div>
          <Mascot float className="relative mx-auto mt-1 h-32" />
        </div>
        <h1 className="mt-6 text-3xl font-extrabold">{title}</h1>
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
  const [params]=useSearchParams();
  const shop=useFeatureReleased('1.3.0') && (params.get('loja')==='1' || loc.state?.from?.startsWith('/lojista'));
  const [art,setArt]=useState<Record<string,string>>({});
  useEffect(()=>{
    if(shop) apiGet<{images:Record<string,string>}>('/public/merchant-entry',{auth:false}).then(r=>setArt(r.images)).catch(()=>undefined);
  },[shop]);
  const poster=art.mobile||art.tablet||art.desktop;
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
    <AuthLayout title={shop?'Acesso do lojista':'Bem-vindo de volta'} subtitle="Entre para continuar suas entregas.">
      {shop && poster && <picture>
        {art.desktop && <source media="(min-width:1024px)" srcSet={publicUrl('splash',art.desktop) || undefined}/>}
        {art.tablet && <source media="(min-width:768px)" srcSet={publicUrl('splash',art.tablet) || undefined}/>}
        <img className="mb-5 max-h-[32dvh] w-full rounded-2xl bg-black object-contain" alt="GO Lojista" src={publicUrl('splash',poster)||undefined}/>
      </picture>}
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
    try {
      await apiPost('/auth/forgot-password', { email: email.trim().toLowerCase() }, { auth: false });
      setSent(true);
    } catch (err) {
      // não revela se o e-mail existe; só o limite de tentativas aparece
      if ((err as { code?: string }).code === 'too_many_requests') setError('Muitas solicitações. Aguarde alguns minutos.');
      else setSent(true);
    } finally {
      setLoading(false);
    }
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
  const [params] = useSearchParams();
  const token = params.get('token');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const issue = passwordIssues(password);
    if (issue) return setError(issue);
    if (password !== confirm) return setError('As senhas não conferem');
    if (!token) return setError('Link inválido ou expirado. Solicite um novo em "Esqueci minha senha".');
    setLoading(true);
    try {
      await apiPost('/auth/reset-password', { token, password }, { auth: false });
      nav('/entrar', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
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
        <p className="mt-4 font-semibold">Sua conta já está ativa{loc.state?.email ? ` (${loc.state.email})` : ''}</p>
        <p className="mt-1 text-sm text-brand-muted">Você já entrou no app. É só continuar de onde parou.</p>
        <Link to="/app"><Button size="lg" block className="mt-8">Ir para o app</Button></Link>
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
