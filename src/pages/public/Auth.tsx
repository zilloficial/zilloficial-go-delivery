import {useFeatureReleased} from '@/hooks/useAppVersion';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, MailCheck } from 'lucide-react';
import { Logo, Mascot, type MascotArt } from '@/components/brand';
import { InstallPrompt } from '@/components/layout';
import { Alert, Button, Field, Input } from '@/components/ui';
import { homeFor, useAuth } from '@/context/AuthProvider';
import { apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidEmail, passwordIssues } from '@/lib/format';

export function AuthLayout({ title, subtitle, children, footer, back = '/boas-vindas', mascot = 'atendimento' }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode; back?: string; mascot?: MascotArt }) {
  return (
    <div className="flex min-h-dvh flex-col bg-[linear-gradient(180deg,#FFF3E8_0%,#FFFFFF_38%)]">
      {/* Coluna flexível: safe-area no topo/base, rodapé ancorado embaixo
          (sem buraco branco) e respiro que encolhe quando o teclado abre. */}
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-5 safe-top safe-bottom [--safe-top-pad:1rem] [--safe-bottom-pad:1.25rem] sm:px-6 md:max-w-lg md:justify-center md:[--safe-top-pad:2.5rem] md:[--safe-bottom-pad:2.5rem]">
        <div
          className="card-dark relative overflow-hidden rounded-4xl px-5 pb-3 pt-4 shadow-[0_24px_48px_-24px_rgba(16,16,16,0.55)]"
          style={{ backgroundImage: 'radial-gradient(115% 95% at 88% -10%, rgba(255,138,0,0.38) 0%, rgba(255,90,0,0.14) 42%, transparent 68%)' }}
        >
          <div className="relative flex items-center justify-between">
            <Link to={back} className="grid min-h-[44px] min-w-[44px] place-items-center rounded-2xl bg-white/10" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></Link>
            <Logo size={28} dark />
            <span aria-hidden className="min-w-[44px]" />
          </div>
          {/* Mascote fixo com chão; no acesso do entregador é o scooter, em destaque sem empurrar o formulário. */}
          <Mascot art={mascot} className={mascot === 'entregador-perfil' ? 'relative mx-auto mt-1 h-40 sm:h-44' : 'relative mx-auto mt-1 h-36'} />
        </div>
        <h1 className="mt-7 text-[1.85rem] font-extrabold leading-tight">{title}</h1>
        {subtitle && <p className="mt-1.5 leading-relaxed text-brand-muted">{subtitle}</p>}
        <div className="mt-6">{children}</div>
        <div aria-hidden className="min-h-8 flex-1 md:hidden" />
        {footer}
        <InstallPrompt />
      </div>
    </div>
  );
}

export function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input type={show ? 'text' : 'password'} {...props} className="pr-12" />
      <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-1 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-xl text-brand-muted" aria-label="Mostrar senha">
        {show ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
      </button>
    </div>
  );
}

export function Login() {
  const { signIn, signIn2fa, session, profile } = useAuth();
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState('');
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [params]=useSearchParams();
  const shop=useFeatureReleased('1.3.0') && (params.get('loja')==='1' || loc.state?.from?.startsWith('/lojista'));
  const courier=!shop && (params.get('entregador')==='1' || loc.state?.from?.startsWith('/entregador'));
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
      if (needsCode) {
        await signIn2fa(code);
        nav('/app', { replace: true });
        return;
      }
      const step = await signIn(email, password);
      if (step === '2fa') { setNeedsCode(true); return; }
      nav('/app', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title={shop?'Acesso do lojista':courier?'Acesso do entregador':'Bem-vindo de volta'}
      subtitle="Entre para continuar suas entregas."
      mascot={courier?'entregador-perfil':'atendimento'}
      footer={<p className="pt-2 text-center text-sm text-brand-muted">Ainda não tem conta? <Link to="/boas-vindas" className="inline-flex min-h-[44px] items-center font-semibold text-brand-orange">Cadastre-se</Link></p>}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {needsCode ? (
          <>
            <p className="text-sm text-brand-muted">
              Verificação em duas etapas ativa: digite o código de 6 dígitos do seu
              aplicativo autenticador (ou um código de recuperação).
            </p>
            <Field label="Código de verificação">
              <Input inputMode="numeric" autoComplete="one-time-code" autoFocus value={code}
                onChange={(e) => setCode(e.target.value)} placeholder="000000" />
            </Field>
          </>
        ) : (
          <>
            <Field label="E-mail"><Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@email.com" /></Field>
            <Field label="Senha"><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Sua senha" /></Field>
            <div className="-my-1 text-right"><Link to="/recuperar-senha" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-orange">Esqueci minha senha</Link></div>
          </>
        )}
        {error && <Alert tone="red">{error}</Alert>}
        <Button type="submit" size="lg" block loading={loading}>{needsCode ? 'Confirmar código' : 'Entrar'}</Button>
      </form>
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
        <Mascot art="acenando" className="mx-auto h-56" />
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
        <Mascot art="bracos-cruzados" className="mx-auto h-56" />
        <p className="mt-6 font-display text-6xl font-extrabold text-gradient">404</p>
        <h1 className="mt-2 text-xl font-bold">Essa rota não existe</h1>
        <p className="mt-1 text-sm text-brand-muted">Parece que o endereço está errado.</p>
        <Link to="/app"><Button className="mt-6">Voltar ao início</Button></Link>
      </div>
    </div>
  );
}
