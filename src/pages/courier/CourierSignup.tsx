import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AuthLayout, PasswordInput } from '../public/Auth';
import { TERMS_VERSION } from '../public/Legal';
import { Alert, Button, Field, Input } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { errorMessage } from '@/lib/errors';
import { ageFrom, isValidCPF, isValidEmail, isValidPhone, maskCPF, maskPhone, onlyDigits, passwordIssues } from '@/lib/format';

/** Etapa 1 do cadastro do motoboy: conta (já entra logado). Documentos, moto e Pix vêm na área logada. */
export default function CourierSignup() {
  const nav = useNavigate();
  const { signUp } = useAuth();
  const [f, setF] = useState({ full_name: '', cpf: '', birth_date: '', phone: '', email: '', password: '', terms: false });
  const [e, setE] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    const x: Record<string, string> = {};
    if (f.full_name.trim().split(/\s+/).length < 2) x.full_name = 'Informe nome e sobrenome';
    if (!isValidCPF(f.cpf)) x.cpf = 'CPF inválido';
    if (!f.birth_date) x.birth_date = 'Obrigatório';
    else if (ageFrom(f.birth_date) < 18) x.birth_date = 'É preciso ter 18 anos ou mais';
    if (!isValidPhone(f.phone)) x.phone = 'WhatsApp inválido';
    if (!isValidEmail(f.email)) x.email = 'E-mail inválido';
    const p = passwordIssues(f.password); if (p) x.password = p;
    if (!f.terms) x.terms = 'Aceite os termos para continuar';
    setE(x);
    if (Object.keys(x).length) return;
    setLoading(true); setErr(null);
    try {
      const outcome = await signUp(f.email, f.password, {
        role: 'courier', full_name: f.full_name.trim(), cpf: onlyDigits(f.cpf), phone: onlyDigits(f.phone), birth_date: f.birth_date,
        terms_version: TERMS_VERSION, user_agent: navigator.userAgent.slice(0, 200),
      });
      if (outcome === 'confirm') nav('/cadastro/concluido', { replace: true, state: { email: f.email, confirm: true } });
      else nav('/entregador/cadastro', { replace: true });
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      setErr(/registered|exists|duplicate/i.test(code) ? 'Este e-mail já possui cadastro.' : errorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title="Seja entregador!" subtitle="Etapa 1 de 5 · seus dados. Depois você envia documentos, moto e Pix." mascot="entregador-perfil">
      <div className="space-y-4">
        <Field label="Nome completo" error={e.full_name}><Input value={f.full_name} onChange={(ev) => setF({ ...f, full_name: ev.target.value })} autoComplete="name" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="CPF" error={e.cpf}><Input inputMode="numeric" value={f.cpf} onChange={(ev) => setF({ ...f, cpf: maskCPF(ev.target.value) })} /></Field>
          <Field label="Nascimento" error={e.birth_date}><Input type="date" value={f.birth_date} onChange={(ev) => setF({ ...f, birth_date: ev.target.value })} /></Field>
        </div>
        <Field label="WhatsApp" error={e.phone}><Input inputMode="tel" value={f.phone} onChange={(ev) => setF({ ...f, phone: maskPhone(ev.target.value) })} /></Field>
        <Field label="E-mail" error={e.email}><Input type="email" value={f.email} onChange={(ev) => setF({ ...f, email: ev.target.value })} autoComplete="email" /></Field>
        <Field label="Senha" error={e.password} hint="Mínimo 10 caracteres, com letras e números"><PasswordInput value={f.password} onChange={(ev) => setF({ ...f, password: ev.target.value })} autoComplete="new-password" /></Field>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={f.terms} onChange={(ev) => setF({ ...f, terms: ev.target.checked })} className="mt-0.5 h-5 w-5 accent-brand-orange" />
          <span>Li e aceito os <Link to="/termos" target="_blank" className="font-semibold text-brand-orange">Termos de uso</Link> e a <Link to="/privacidade" target="_blank" className="font-semibold text-brand-orange">Política de privacidade</Link>.</span>
        </label>
        {e.terms && <p className="text-xs font-medium text-red-600">{e.terms}</p>}
        {err && <><Alert tone="red">{err}</Alert>
        {/já possui cadastro/.test(err) && <p className="text-sm">É você? <Link to="/entrar?entregador=1" className="font-semibold text-brand-orange">Entrar</Link> ou <Link to="/entrar" className="font-semibold text-brand-orange">recuperar a senha</Link>.</p>}</>}
        <Button size="lg" block loading={loading} onClick={submit}>Criar conta</Button>
      </div>
    </AuthLayout>
  );
}
