import { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, ShieldOff } from 'lucide-react';
import { Alert, Button, Card, Field, Input } from '@/components/ui';
import { apiGet, apiPost, setTokens, type TokenPair } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { passwordIssues } from '@/lib/format';
import { PasswordInput } from '@/pages/public/Auth';

/**
 * Segurança da conta: verificação em duas etapas (TOTP) e troca de senha.
 * O segredo do autenticador só aparece na ativação; códigos de recuperação
 * só uma vez. Nada disso fica guardado no aparelho.
 */
export function SecuritySettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [recoveryLeft, setRecoveryLeft] = useState(0);
  const [step, setStep] = useState<'idle' | 'setup' | 'confirm' | 'codes' | 'disable' | 'password'>('idle');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [code, setCode] = useState('');
  const [secret, setSecret] = useState('');
  const [otpauth, setOtpauth] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => apiGet<{ enabled: boolean; recovery_codes_left: number }>('/auth/2fa')
    .then((r) => { setEnabled(r.enabled); setRecoveryLeft(r.recovery_codes_left); })
    .catch(() => setEnabled(false));
  useEffect(() => { void load(); }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    finally { setBusy(false); }
  };

  return (
    <>
      <h2 className="mb-2 mt-6 font-display text-lg font-extrabold">Segurança</h2>
      <Card className="space-y-3">
        <p className="flex items-center gap-2 font-semibold">
          {enabled
            ? <ShieldCheck className="h-5 w-5 text-emerald-600" />
            : <ShieldOff className="h-5 w-5 text-brand-muted" />}
          Verificação em duas etapas {enabled === null ? '…' : enabled ? 'ATIVA' : 'desativada'}
        </p>
        <p className="text-sm text-brand-muted">
          Além da senha, o login pede o código do aplicativo autenticador
          (Google Authenticator, Authy etc.). Mesmo se a senha vazar, ninguém entra sem o seu celular.
          {enabled && recoveryLeft > 0 && ` Códigos de recuperação restantes: ${recoveryLeft}.`}
        </p>

        {step === 'idle' && (
          <div className="flex flex-col gap-2">
            {!enabled && (
              <Button block onClick={() => setStep('setup')}>Ativar verificação em duas etapas</Button>
            )}
            {enabled && (
              <Button variant="outline" block onClick={() => setStep('disable')}>Desativar verificação em duas etapas</Button>
            )}
            <Button variant="outline" block onClick={() => setStep('password')}>
              <KeyRound className="mr-2 h-4 w-4" /> Trocar minha senha
            </Button>
          </div>
        )}

        {step === 'setup' && (
          <div className="space-y-3">
            <Field label="Confirme sua senha atual">
              <PasswordInput autoComplete="current-password" value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Button block loading={busy} disabled={!password} onClick={() => run(async () => {
              const r = await apiPost<{ secret: string; otpauth_url: string }>('/auth/2fa/setup', { password });
              setSecret(r.secret); setOtpauth(r.otpauth_url); setPassword(''); setStep('confirm');
            })}>Continuar</Button>
            <Button variant="ghost" block onClick={() => setStep('idle')}>Cancelar</Button>
          </div>
        )}

        {step === 'confirm' && (
          <div className="space-y-3">
            <p className="text-sm text-brand-muted">
              No aplicativo autenticador, adicione uma conta com esta chave
              (ou toque no link se o autenticador estiver neste celular) e digite o código gerado:
            </p>
            <p className="break-all rounded-2xl bg-brand-bg p-3 text-center font-mono text-sm font-bold tracking-wider">{secret}</p>
            <a href={otpauth} className="block text-center text-sm font-semibold text-brand-orange">
              Abrir no aplicativo autenticador
            </a>
            <Field label="Código de 6 dígitos">
              <Input inputMode="numeric" autoComplete="one-time-code" value={code}
                onChange={(e) => setCode(e.target.value)} placeholder="000000" />
            </Field>
            <Button block loading={busy} disabled={code.trim().length < 6} onClick={() => run(async () => {
              const r = await apiPost<{ recovery_codes: string[] }>('/auth/2fa/confirm', { code: code.trim() });
              setCodes(r.recovery_codes); setSecret(''); setCode(''); setStep('codes'); await load();
            })}>Confirmar e ativar</Button>
            <Button variant="ghost" block onClick={() => { setSecret(''); setStep('idle'); }}>Cancelar</Button>
          </div>
        )}

        {step === 'codes' && (
          <div className="space-y-3">
            <Alert tone="orange">
              Guarde estes códigos de recuperação num lugar seguro. Eles aparecem só agora
              e cada um entra uma única vez se você perder o celular.
            </Alert>
            <div className="grid grid-cols-2 gap-2">
              {codes.map((c) => (
                <p key={c} className="rounded-xl bg-brand-bg p-2 text-center font-mono text-sm font-bold">{c}</p>
              ))}
            </div>
            <Button block onClick={() => { setCodes([]); setStep('idle'); }}>Já guardei os códigos</Button>
          </div>
        )}

        {step === 'disable' && (
          <div className="space-y-3">
            <Field label="Senha atual">
              <PasswordInput autoComplete="current-password" value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Código do autenticador (ou de recuperação)">
              <Input autoComplete="one-time-code" value={code}
                onChange={(e) => setCode(e.target.value)} placeholder="000000" />
            </Field>
            <Button variant="danger" block loading={busy} disabled={!password || code.trim().length < 6}
              onClick={() => run(async () => {
                await apiPost('/auth/2fa/disable', { password, code: code.trim() });
                setPassword(''); setCode(''); setStep('idle'); await load();
                setMsg({ tone: 'green', text: 'Verificação em duas etapas desativada.' });
              })}>Desativar</Button>
            <Button variant="ghost" block onClick={() => setStep('idle')}>Cancelar</Button>
          </div>
        )}

        {step === 'password' && (
          <div className="space-y-3">
            <Field label="Senha atual">
              <PasswordInput autoComplete="current-password" value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {enabled && (
              <Field label="Código do autenticador (ou de recuperação)">
                <Input autoComplete="one-time-code" value={code}
                  onChange={(e) => setCode(e.target.value)} placeholder="000000" />
              </Field>
            )}
            <Field label="Nova senha (mínimo 10, letras e números)">
              <PasswordInput autoComplete="new-password" value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)} />
            </Field>
            <Button block loading={busy} disabled={!password || !newPassword || (!!enabled && code.trim().length < 6)} onClick={() => run(async () => {
              const issue = passwordIssues(newPassword);
              if (issue) throw new Error(issue);
              const r = await apiPost<TokenPair>('/auth/change-password',
                { current_password: password, new_password: newPassword, ...(enabled ? { code: code.trim() } : {}) });
              setTokens(r);
              setPassword(''); setNewPassword(''); setCode(''); setStep('idle');
              setMsg({ tone: 'green', text: 'Senha trocada. As outras sessões foram encerradas.' });
            })}>Trocar senha</Button>
            <Button variant="ghost" block onClick={() => setStep('idle')}>Cancelar</Button>
          </div>
        )}

        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      </Card>
    </>
  );
}
