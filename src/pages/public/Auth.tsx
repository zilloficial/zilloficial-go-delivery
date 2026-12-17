import {useFeatureReleased} from '@/hooks/useAppVersion';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Eye, EyeOff, Lock, Mail, MailCheck, MapPin } from 'lucide-react';
import { Logo, Mascot, type MascotArt } from '@/components/brand';
import { InstallPrompt } from '@/components/layout';
import { Alert, Button, Field, Input } from '@/components/ui';
import { homeFor, useAuth } from '@/context/AuthProvider';
import { apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidEmail, passwordIssues } from '@/lib/format';

/** Mapa decorativo claro com rota laranja e pin (referência do dono,
 * 2026-12-16): só enfeite atrás do mascote, sem texto nem interação. */
function MapDecor({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" className={className}>
      <g fill="#F3F4F6">
        <rect x="18" y="26" width="54" height="38" rx="6" /><rect x="92" y="14" width="40" height="58" rx="6" />
        <rect x="150" y="34" width="66" height="34" rx="6" /><rect x="238" y="16" width="44" height="52" rx="6" />
        <rect x="306" y="30" width="58" height="36" rx="6" /><rect x="30" y="96" width="62" height="42" rx="6" />
        <rect x="118" y="104" width="44" height="56" rx="6" /><rect x="196" y="92" width="58" height="40" rx="6" />
        <rect x="286" y="100" width="48" height="54" rx="6" /><rect x="52" y="176" width="52" height="44" rx="6" />
        <rect x="140" y="188" width="64" height="38" rx="6" /><rect x="238" y="172" width="46" height="52" rx="6" />
        <rect x="316" y="188" width="56" height="40" rx="6" />
      </g>
      <g stroke="#E5E7EB" strokeWidth="10" strokeLinecap="round">
        <path d="M-10 82 H410" /><path d="M-10 160 H410" /><path d="M-10 244 H410" />
        <path d="M82 -10 V310" /><path d="M178 -10 V310" /><path d="M270 -10 V310" /><path d="M348 -10 V310" />
      </g>
      <path d="M36 262 C110 214 128 196 188 168 C248 140 292 118 338 62" fill="none" stroke="#FF5A00" strokeWidth="5" strokeLinecap="round" strokeDasharray="1 14" />
      <circle cx="36" cy="262" r="8" fill="#FF5A00" stroke="#fff" strokeWidth="3" />
    </svg>
  );
}

export function AuthLayout({ title, subtitle, children, footer, back = '/boas-vindas', mascot = 'original' }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode; back?: string; mascot?: MascotArt }) {
  const accent = title.endsWith('!') ? title.slice(-1) : '';
  const plainTitle = accent ? title.slice(0, -1) : title;
  return (
    /* Tela fixa (pedido do dono, 2026-12-16): altura exata da viewport e
       página sem rolagem em qualquer aparelho. Se o conteúdo não couber
       (cadastro longo, tela baixa, teclado aberto), rola SÓ a coluna do
       formulário por dentro; o painel do mascote/mapa fica parado. */
    <div className="h-[calc(100vh-var(--go-top-banner,0px))] h-[calc(100dvh-var(--go-top-banner,0px))] overflow-hidden bg-white lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      {/* Coluna do formulário: mobile igual à referência, tablet com
          largura confortável, desktop sem esticar campo de ponta a ponta.
          É o único elemento que rola, e só por dentro. */}
      <div className="h-full min-h-0 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]">
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col [&>*]:shrink-0 px-5 safe-top safe-bottom [--safe-top-pad:0.75rem] [--safe-bottom-pad:1rem] sm:px-8 md:max-w-2xl md:px-12 lg:max-w-xl lg:justify-center lg:px-14 lg:[--safe-top-pad:1.5rem] lg:[--safe-bottom-pad:1.5rem] xl:px-20">
          <div className="relative flex items-center justify-center">
            <Link to={back} className="absolute left-0 grid h-11 w-11 place-items-center rounded-full bg-brand-orangeSoft text-brand-black transition hover:bg-brand-orange/15 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-orange/30" aria-label="Voltar"><ArrowLeft className="h-5 w-5" /></Link>
            <Logo size={32} />
          </div>
          {/* Mobile/tablet: título à esquerda, mascote à direita sobre o mapa. */}
          <div className="relative mt-3 lg:hidden">
            <MapDecor className="pointer-events-none absolute -right-5 top-0 h-40 w-60 opacity-90 [mask-image:linear-gradient(180deg,black_55%,transparent)] sm:-right-8 md:h-52 md:w-80" />
            <MapPin aria-hidden className="absolute right-3 top-1 h-8 w-8 fill-brand-orange text-brand-orange drop-shadow md:right-10 md:h-10 md:w-10" />
            <div aria-hidden className="absolute -right-4 top-2 md:right-0"><Mascot art={mascot} eager ground={false} className="h-48 md:h-64 [@media(max-height:800px)]:h-36 [@media(max-height:800px)]:md:h-52" /></div>
            <div className="relative max-w-[57%] pt-8 md:max-w-[55%] md:pt-12 [@media(max-height:800px)]:pt-4">
              <h1 className="text-[1.85rem] font-extrabold leading-[1.08] tracking-tight md:text-[2.75rem]">{plainTitle}{accent && <span className="text-brand-orange">{accent}</span>}</h1>
              {subtitle && <p className="mt-2 leading-relaxed text-brand-black/80 md:text-lg">{subtitle}</p>}
            </div>
            <div aria-hidden className="h-14 md:h-20 [@media(max-height:800px)]:h-6" />
          </div>
          {/* Desktop: título na coluna do formulário, mascote no painel ao lado.
              Escala menor para caber inteiro em tela baixa (1366×768); em
              tela alta o título volta ao tamanho cheio. */}
          <div className="hidden lg:block">
            <h1 className="mt-6 text-[2.6rem] font-extrabold leading-[1.08] tracking-tight [@media(min-height:900px)]:mt-8 [@media(min-height:900px)]:text-5xl">{plainTitle}{accent && <span className="text-brand-orange">{accent}</span>}</h1>
            {subtitle && <p className="mt-2 leading-relaxed text-brand-black/80 [@media(min-height:900px)]:mt-3 [@media(min-height:900px)]:text-lg">{subtitle}</p>}
          </div>
          <div className="mt-1 md:mt-3 lg:mt-6 [@media(min-height:900px)]:lg:mt-8">{children}</div>
          <InstallPrompt />
          <div aria-hidden className="min-h-4 flex-1 lg:hidden" />
          {footer}
        </div>
      </div>
      {/* Painel desktop: mapa claro, rota, pin e mascote grande sem corte,
          fixo — nunca rola junto com o formulário. */}
      <aside aria-hidden className="relative hidden h-full min-h-0 overflow-hidden bg-[linear-gradient(160deg,#FFF7EF_0%,#FFF3E8_55%,#FFE7D3_100%)] lg:block">
        <MapDecor className="absolute inset-0 h-full w-full opacity-80" />
        <MapPin className="absolute right-[16%] top-[10%] h-12 w-12 fill-brand-orange text-brand-orange drop-shadow-lg" />
        <div className="relative flex h-full items-end justify-center pb-[4dvh]">
          <Mascot art={mascot} eager ground={false} className="h-[68dvh] max-h-[700px]" />
        </div>
      </aside>
    </div>
  );
}

export function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Lock aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-brand-muted" />
      <Input type={show ? 'text' : 'password'} {...props} className="h-[3.25rem] rounded-[1.15rem] bg-white pl-12 pr-12" />
      <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-1 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-xl text-brand-muted focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-orange/30" aria-label={show ? 'Ocultar senha' : 'Mostrar senha'} aria-pressed={show}>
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
      title={shop?'Acesso do lojista':courier?'Acesso do entregador':'Bem-vindo de volta!'}
      subtitle="Entre para continuar suas entregas."
      mascot={courier?'entregador-perfil':'original'}
      footer={(
        <div className="pt-3">
          <div className="flex items-center gap-4" aria-hidden><span className="h-px flex-1 bg-black/10" /><span className="text-sm text-brand-black/70">Ainda não tem conta?</span><span className="h-px flex-1 bg-black/10" /></div>
          <Link to="/boas-vindas" className="mt-3 flex h-[3.25rem] items-center justify-center rounded-[1.15rem] border border-brand-orange bg-white text-base font-bold text-brand-orangeDeep transition hover:bg-brand-orangeSoft focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-orange/30">Criar conta</Link>
        </div>
      )}
    >
      <form onSubmit={submit} className="space-y-3.5" noValidate>
        {needsCode ? (
          <>
            <p className="leading-relaxed text-brand-black/80">
              Verificação em duas etapas ativa: digite o código de 6 dígitos do seu
              aplicativo autenticador (ou um código de recuperação).
            </p>
            <div>
              <label htmlFor="login-codigo" className="label text-base font-bold">Código de verificação</label>
              <Input id="login-codigo" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code}
                onChange={(e) => setCode(e.target.value)} placeholder="000000"
                className="h-[3.25rem] rounded-[1.15rem] bg-white text-center text-lg font-bold tracking-[0.35em]" />
            </div>
          </>
        ) : (
          <>
            <div>
              <label htmlFor="login-email" className="label text-base font-bold">E-mail</label>
              <div className="relative">
                <Mail aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-brand-muted" />
                <Input id="login-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@email.com" className="h-[3.25rem] rounded-[1.15rem] bg-white pl-12" />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="login-senha" className="label mb-0 text-base font-bold">Senha</label>
                <Link to="/recuperar-senha" className="inline-flex min-h-[44px] items-center text-sm font-bold text-brand-orangeDeep">Esqueci minha senha</Link>
              </div>
              <PasswordInput id="login-senha" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Sua senha" />
            </div>
          </>
        )}
        {error && <Alert tone="red">{error}</Alert>}
        <Button type="submit" size="lg" block loading={loading} className="h-14 rounded-[1.15rem] text-lg font-bold">{needsCode ? 'Confirmar código' : <>Entrar <ArrowRight className="h-5 w-5" /></>}</Button>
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
  const loc = useLocation() as { state?: { email?: string; confirm?: boolean } };
  const [resent, setResent] = useState(false);
  if (loc.state?.confirm) {
    return (
      <AuthLayout title="Confirme seu e-mail" back="/entrar">
        <div className="text-center">
          <MailCheck className="mx-auto h-14 w-14 text-brand-orange" />
          <p className="mt-4 font-semibold">Enviamos um link de confirmação{loc.state.email ? ` para ${loc.state.email}` : ''}</p>
          <p className="mt-1 text-sm text-brand-muted">Abra o e-mail e toque em "Confirmar e-mail" para ativar sua conta. O link vale por 24 horas.</p>
          {resent
            ? <p className="mt-6 text-sm font-semibold">Novo link enviado. Confira também a caixa de spam.</p>
            : (
              <Button size="lg" block className="mt-8" onClick={async () => {
                await apiPost('/auth/resend-confirmation', { email: loc.state?.email ?? '' }, { auth: false }).catch(() => null);
                setResent(true);
              }}>Reenviar link</Button>
            )}
          <Link to="/entrar"><Button size="lg" block variant="outline" className="mt-3">Ir para o login</Button></Link>
        </div>
      </AuthLayout>
    );
  }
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

export function ConfirmEmail() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState<'working' | 'done' | 'error'>('working');
  useEffect(() => {
    if (!token) { setState('error'); return; }
    let alive = true;
    apiPost('/auth/confirm-email', { token }, { auth: false })
      .then(() => { if (alive) setState('done'); })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [token]);
  return (
    <AuthLayout title="Confirmar e-mail" back="/entrar">
      <div className="text-center">
        {state === 'working' && <p className="font-semibold">Confirmando seu e-mail…</p>}
        {state === 'done' && (
          <>
            <MailCheck className="mx-auto h-14 w-14 text-brand-orange" />
            <p className="mt-4 font-semibold">E-mail confirmado!</p>
            <p className="mt-1 text-sm text-brand-muted">Sua conta está ativa. Entre para continuar.</p>
            <Button size="lg" block className="mt-8" onClick={() => nav('/entrar', { replace: true })}>Entrar</Button>
          </>
        )}
        {state === 'error' && (
          <>
            <p className="font-semibold">Link inválido ou expirado</p>
            <p className="mt-1 text-sm text-brand-muted">Entre com seu e-mail e peça um novo link de confirmação.</p>
            <Button size="lg" block className="mt-8" onClick={() => nav('/entrar', { replace: true })}>Ir para o login</Button>
          </>
        )}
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
