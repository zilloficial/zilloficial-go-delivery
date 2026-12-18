import {useFeatureReleased} from '@/hooks/useAppVersion';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AuthLayout, PasswordInput } from '../public/Auth';
import { TERMS_VERSION } from '../public/Legal';
import { Alert, Button, Field, Input, Select, Steps, Textarea } from '@/components/ui';
import { LocationPicker } from '@/components/map/LocationPicker';
import { useAuth } from '@/context/AuthProvider';
import { errorMessage } from '@/lib/errors';
import { lookupCep } from '@/lib/cep';
import { CnpjLookup } from '@/components/CnpjLookup';
import type { CnpjStore } from '@/lib/cnpj';
import { useGeocoder } from '@/hooks/useGeocode';
import type { LatLng } from '@/lib/geo';
import {
  isValidCNPJ, isValidCPF, isValidEmail, isValidPhone, maskCEP, maskCNPJ, maskCPF, maskPhone, onlyDigits, passwordIssues,
} from '@/lib/format';

const SEGMENTS = ['Restaurante', 'Lanchonete', 'Pizzaria', 'Mercado', 'Farmácia', 'Loja de roupas', 'Eletrônicos', 'Pet shop', 'Floricultura', 'Escritório / serviços', 'Gráfica', 'Outro'];

export default function MerchantSignup() {
  const requireDocs=useFeatureReleased('1.3.0');
  const nav = useNavigate();
  const { signUp } = useAuth();
  const geocode = useGeocoder();
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [f, setF] = useState({
    full_name: '', cpf: '', phone: '', email: '', password: '', terms: false,
    trade_name: '', legal_name: '', cnpj: '', segment: '', what_sells: '', business_phone: '',
    cep: '', street: '', number: '', district: '', city: '', state: '', complement: '', reference: '',
  });
  const [point, setPoint] = useState<LatLng | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((s) => ({ ...s, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value }));

  const validate = (): boolean => {
    const e: Record<string, string> = {};
    if (step === 0) {
      if (f.full_name.trim().split(/\s+/).length < 2) e.full_name = 'Informe nome e sobrenome';
      if (!isValidCPF(f.cpf)) e.cpf = 'CPF inválido';
      if (!isValidPhone(f.phone)) e.phone = 'WhatsApp inválido';
      if (!isValidEmail(f.email)) e.email = 'E-mail inválido';
      const p = passwordIssues(f.password); if (p) e.password = p;
      if (!f.terms) e.terms = 'Aceite os termos para continuar';
    }
    if (step === 1) {
      if (f.trade_name.trim().length < 2) e.trade_name = 'Informe o nome do estabelecimento';
      if ((requireDocs || f.cnpj) && !isValidCNPJ(f.cnpj)) e.cnpj = 'CNPJ inválido';
      if (!f.segment) e.segment = 'Escolha o segmento';
      if (f.what_sells.trim().length < 3) e.what_sells = 'Conte o que a loja vende';
      if (f.business_phone && !isValidPhone(f.business_phone)) e.business_phone = 'Telefone inválido';
    }
    if (step === 2) {
      if (onlyDigits(f.cep).length !== 8) e.cep = 'CEP inválido';
      if (!f.street) e.street = 'Obrigatório';
      if (!f.number) e.number = 'Obrigatório';
      if (!f.district) e.district = 'Obrigatório';
      if (!f.city) e.city = 'Obrigatório';
      if (!/^[A-Za-z]{2}$/.test(f.state)) e.state = 'UF';
      if (!point) e.point = 'Marque o estabelecimento no mapa';
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const onCep = async (v: string) => {
    setF((s) => ({ ...s, cep: maskCEP(v) }));
    if (onlyDigits(v).length === 8) {
      const r = await lookupCep(v).catch(() => null);
      if (r) {
        setF((s) => ({ ...s, street: r.street || s.street, district: r.district || s.district, city: r.city, state: r.state }));
        const p = await geocode(`${r.street}, ${r.city} - ${r.state}, ${onlyDigits(v)}`).catch(() => null);
        if (p) setPoint(p);
      }
    }
  };

  // Loja identificada pelo CNPJ: preenche negócio + endereço (editável)
  // e já marca o ponto de coleta no mapa.
  const onCnpjFound = (store: CnpjStore) => {
    const a = store.address;
    setF((s) => ({
      ...s,
      trade_name: store.tradeName || s.trade_name,
      legal_name: store.legalName || s.legal_name,
      segment: store.segment ?? s.segment,
      business_phone: store.phone ? maskPhone(store.phone) : s.business_phone,
      cep: a.cep ? maskCEP(a.cep) : s.cep,
      street: a.street || s.street,
      number: a.number || s.number,
      district: a.district || s.district,
      city: a.city || s.city,
      state: a.state || s.state,
      complement: a.complement || s.complement,
    }));
    setErrors((e) => ({ ...e, cnpj: '', trade_name: '' }));
    const query = [[a.street, a.number].filter(Boolean).join(', '), a.district,
      [a.city, a.state].filter(Boolean).join(' - '), a.cep].filter(Boolean).join(', ');
    if (query) void geocode(query).then((p) => { if (p) setPoint(p); }).catch(() => null);
  };

  const next = () => { if (validate()) setStep((s) => s + 1); };

  const submit = async () => {
    if (!validate()) return;
    setLoading(true); setSubmitError(null);
    try {
      const outcome = await signUp(f.email, f.password, {
        role: 'merchant', full_name: f.full_name.trim(), cpf: onlyDigits(f.cpf), phone: onlyDigits(f.phone),
        trade_name: f.trade_name.trim(), segment: f.segment, what_sells: f.what_sells.trim(),
        // Opcionais vazios vão omitidos: mandar '' fazia o servidor recusar
        // o cadastro inteiro (telefone comercial/CNPJ não preenchidos).
        ...(f.legal_name.trim() ? { legal_name: f.legal_name.trim() } : {}),
        ...(onlyDigits(f.cnpj) ? { cnpj: onlyDigits(f.cnpj) } : {}),
        ...(onlyDigits(f.business_phone) ? { business_phone: onlyDigits(f.business_phone) } : {}),
        terms_version: TERMS_VERSION, user_agent: navigator.userAgent.slice(0, 200),
        address: {
          cep: onlyDigits(f.cep), street: f.street.trim(), number: f.number.trim(), district: f.district.trim(), city: f.city.trim(),
          state: f.state.toUpperCase(), complement: f.complement.trim(), reference: f.reference.trim(), lat: point!.lat, lng: point!.lng,
        },
      });
      if (outcome === 'confirm') nav('/cadastro/concluido', { replace: true, state: { email: f.email, confirm: true } });
      else nav('/lojista', { replace: true });
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      setSubmitError(/registered|exists|duplicate/i.test(code) ? 'Este e-mail já possui cadastro.' : errorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const titles = ['Seus dados', 'Seu negócio', 'Endereço de coleta'];
  return (
    <AuthLayout title={titles[step]} subtitle={`Cadastro de lojista · etapa ${step + 1} de 3`}>
      <Steps total={3} current={step} />
      <AnimatePresence mode="wait">
        <motion.div key={step} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="mt-6 space-y-4">
          {step === 0 && (
            <>
              <Field label="Nome completo" error={errors.full_name}><Input value={f.full_name} onChange={set('full_name')} autoComplete="name" /></Field>
              <Field label="CPF" error={errors.cpf}><Input inputMode="numeric" value={f.cpf} onChange={(e) => setF((s) => ({ ...s, cpf: maskCPF(e.target.value) }))} /></Field>
              <Field label="WhatsApp" error={errors.phone}><Input inputMode="tel" value={f.phone} onChange={(e) => setF((s) => ({ ...s, phone: maskPhone(e.target.value) }))} /></Field>
              <Field label="E-mail" error={errors.email}><Input type="email" value={f.email} onChange={set('email')} autoComplete="email" /></Field>
              <Field label="Senha" error={errors.password} hint="Mínimo 10 caracteres, com letras e números"><PasswordInput value={f.password} onChange={set('password')} autoComplete="new-password" /></Field>
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" checked={f.terms} onChange={set('terms')} className="mt-0.5 h-5 w-5 accent-brand-orange" />
                <span>Li e aceito os <Link to="/termos" target="_blank" className="font-semibold text-brand-orange">Termos de uso</Link> e a <Link to="/privacidade" target="_blank" className="font-semibold text-brand-orange">Política de privacidade</Link>.</span>
              </label>
              {errors.terms && <p className="text-xs font-medium text-red-600">{errors.terms}</p>}
            </>
          )}
          {step === 1 && (
            <>
              <Field label={requireDocs?'CNPJ da loja':'CNPJ da loja (opcional)'} error={errors.cnpj}
                hint="Digite o CNPJ e busque: preenchemos nome, razão social, telefone e endereço da loja.">
                <Input inputMode="numeric" placeholder="00.000.000/0000-00" value={f.cnpj}
                  onChange={(e) => setF((s) => ({ ...s, cnpj: maskCNPJ(e.target.value) }))} />
              </Field>
              <CnpjLookup cnpj={f.cnpj} onFound={onCnpjFound} />
              <Field label="Nome do estabelecimento" error={errors.trade_name}><Input value={f.trade_name} onChange={set('trade_name')} /></Field>
              <Field label="Segmento" error={errors.segment}>
                <Select value={f.segment} onChange={set('segment')}><option value="">Selecione</option>{SEGMENTS.map((s) => <option key={s}>{s}</option>)}</Select>
              </Field>
              <Field label="O que a loja vende" error={errors.what_sells} hint="Ex.: lanches, pizzas e bebidas; roupas femininas; ração e acessórios pet"><Textarea value={f.what_sells} maxLength={300} rows={2} onChange={set('what_sells')} /></Field>
              <Field label="Razão social (opcional)"><Input value={f.legal_name} onChange={set('legal_name')} /></Field>
              <Field label="Telefone comercial (opcional)" error={errors.business_phone}><Input inputMode="tel" value={f.business_phone} onChange={(e) => setF((s) => ({ ...s, business_phone: maskPhone(e.target.value) }))} /></Field>
              <p className="text-xs text-brand-muted">A logo do estabelecimento pode ser enviada no seu perfil após o primeiro acesso.</p>
            </>
          )}
          {step === 2 && (
            <>
              <LocationPicker value={point} onChange={setPoint} onPlace={(p) => setF((s) => ({
                ...s, cep: p.cep ? maskCEP(p.cep) : s.cep, street: p.street || s.street, number: p.number || s.number,
                district: p.district || s.district, city: p.city || s.city, state: p.state || s.state,
              }))} />
              {errors.point && <p className="text-xs font-medium text-red-600">{errors.point}</p>}
              <div className="grid grid-cols-2 gap-3">
                <Field label="CEP" error={errors.cep}><Input inputMode="numeric" value={f.cep} onChange={(e) => onCep(e.target.value)} /></Field>
                <Field label="Número" error={errors.number}><Input value={f.number} onChange={set('number')} /></Field>
              </div>
              <Field label="Rua" error={errors.street}><Input value={f.street} onChange={set('street')} /></Field>
              <Field label="Bairro" error={errors.district}><Input value={f.district} onChange={set('district')} /></Field>
              <div className="grid grid-cols-[1fr_88px] gap-3">
                <Field label="Cidade" error={errors.city}><Input value={f.city} onChange={set('city')} /></Field>
                <Field label="UF" error={errors.state}><Input maxLength={2} value={f.state} onChange={(e) => setF((s) => ({ ...s, state: e.target.value.toUpperCase() }))} /></Field>
              </div>
              <Field label="Complemento"><Input value={f.complement} onChange={set('complement')} /></Field>
              <Field label="Ponto de referência"><Input value={f.reference} onChange={set('reference')} /></Field>
            </>
          )}
        </motion.div>
      </AnimatePresence>
      {submitError && <div className="mt-4"><Alert tone="red">{submitError}</Alert>
        {/já possui cadastro/.test(submitError) && <p className="mt-2 text-sm">É você? <Link to="/entrar?loja=1" className="font-semibold text-brand-orange">Entrar</Link> ou <Link to="/entrar" className="font-semibold text-brand-orange">recuperar a senha</Link>.</p>}</div>}
      <div className="mt-7 flex gap-3">
        {step > 0 && <Button variant="outline" size="lg" onClick={() => setStep((s) => s - 1)}>Voltar</Button>}
        {step < 2 ? <Button size="lg" block onClick={next}>Continuar</Button> : <Button size="lg" block loading={loading} onClick={submit}>{requireDocs?'Criar conta e enviar documentos':'Criar conta'}</Button>}
      </div>
    </AuthLayout>
  );
}
