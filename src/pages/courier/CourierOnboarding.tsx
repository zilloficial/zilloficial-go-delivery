import { useEffect, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Camera, CheckCircle2, FileCheck2, Hourglass, LogOut, Upload, XCircle } from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import { FullScreenLoader } from '@/components/layout';
import { Alert, Button, Field, Input, Select, Steps } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
import { useCapabilities } from '@/hooks/useCapabilities';
import { supabase } from '@/lib/supabase';
import { callFunction, rpc } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { uploadFile } from '@/lib/storage';
import { isValidPlate, maskPlate } from '@/lib/format';
import { cn } from '@/lib/cn';

type DocType = 'cnh' | 'vehicle_document' | 'selfie';

function FileBox({ label, done, onFile, accept = 'image/*', capture }: { label: string; done: boolean; onFile: (f: File) => void; accept?: string; capture?: 'user' | 'environment' }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-3 rounded-2xl border-2 border-dashed p-4 transition', done ? 'border-emerald-300 bg-emerald-50' : 'border-black/10 hover:bg-brand-bg')}>
      {done ? <CheckCircle2 className="h-6 w-6 text-emerald-600" /> : capture ? <Camera className="h-6 w-6 text-brand-orange" /> : <Upload className="h-6 w-6 text-brand-orange" />}
      <span className="flex-1 text-sm font-medium">{label}</span>
      <span className="text-xs text-brand-muted">{done ? 'Enviado' : 'Enviar'}</span>
      <input type="file" accept={accept} capture={capture} className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
    </label>
  );
}

export function StatusScreen({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  const { signOut } = useAuth();
  return (
    <div className="flex min-h-dvh flex-col bg-white px-6 pt-6 safe-top">
      <div className="mx-auto flex w-full max-w-md items-center justify-between"><Logo size={28} />
        <button onClick={signOut} className="flex items-center gap-1 text-sm text-brand-muted"><LogOut className="h-4 w-4" />Sair</button></div>
      <div className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center pb-16 text-center">
        <Mascot float className="h-60" />
        <div className="mt-6 flex items-center gap-2 text-brand-orange">{icon}</div>
        <h1 className="mt-2 text-2xl font-extrabold">{title}</h1>
        <p className="mt-2 text-brand-muted">{text}</p>
        <div className="mt-6 w-full">{children}</div>
      </div>
    </div>
  );
}

export default function CourierOnboarding() {
  const { profile, refreshProfile } = useAuth();
  const { courier, vehicle, loading, reload } = useCourier();
  const { caps } = useCapabilities();
  const [step, setStep] = useState(0);
  const [docs, setDocs] = useState<Record<DocType, boolean>>({ cnh: false, vehicle_document: false, selfie: false });
  const [cnhExpiry, setCnhExpiry] = useState('');
  const [pendingCnh, setPendingCnh] = useState<File | null>(null);
  const [moto, setMoto] = useState({ brand: '', model: '', year: '', color: '', plate: '' });
  const [pix, setPix] = useState({ type: 'cpf', key: '', holder: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [verifySent, setVerifySent] = useState(false);

  useEffect(() => {
    if (!profile) return;
    supabase.from('courier_documents').select('doc_type').eq('courier_id', profile.id).then(({ data }) => {
      const s = { cnh: false, vehicle_document: false, selfie: false };
      (data ?? []).forEach((d: { doc_type: DocType }) => { s[d.doc_type] = true; });
      setDocs(s);
    });
    setPix((p) => ({ ...p, holder: p.holder || profile.full_name }));
  }, [profile]);
  useEffect(() => { if (vehicle) setMoto({ ...vehicle, year: String(vehicle.year) }); }, [vehicle]);
  useEffect(() => { if (courier?.pix_key) setPix({ type: courier.pix_key_type ?? 'cpf', key: courier.pix_key, holder: courier.pix_holder_name ?? '' }); }, [courier]);

  if (loading || !courier) return <FullScreenLoader />;
  if (courier.approval_status === 'approved') return <Navigate to="/entregador" replace />;
  if (courier.approval_status === 'in_review') {
    return (
      <StatusScreen icon={<Hourglass className="h-5 w-5" />} title="Cadastro em análise"
        text="Estamos verificando seus documentos. Você será notificado assim que for aprovado. Enquanto isso, ainda não é possível receber entregas.">
        {caps?.identity_verification && !verifySent && (
          <Button block onClick={async () => { try { await callFunction('courier-verification', {}); setVerifySent(true); } catch (e) { setErr(errorMessage(e)); } }}>
            <FileCheck2 className="h-4 w-4" />Enviar documentos para verificação
          </Button>
        )}
        {verifySent && <Alert tone="green">Documentos enviados ao serviço de verificação.</Alert>}
        {err && <Alert tone="red">{err}</Alert>}
        <Button variant="outline" block className="mt-3" onClick={reload}>Atualizar status</Button>
      </StatusScreen>
    );
  }

  const uid = profile!.id;
  const upload = async (type: DocType | 'avatar', file: File, extra?: { cnh_expires_at?: string }) => {
    setBusy(true); setErr(null);
    try {
      if (type === 'avatar') {
        const path = `${uid}/avatar-${Date.now()}.jpg`;
        await uploadFile('avatars', path, file);
        const { error } = await supabase.from('profiles').update({ avatar_path: path }).eq('id', uid);
        if (error) throw error;
        await refreshProfile();
      } else {
        const ext = file.type === 'application/pdf' ? 'pdf' : 'jpg';
        const path = `${uid}/${type}-${Date.now()}.${ext}`;
        await uploadFile('courier-documents', path, file, { compress: ext === 'jpg' });
        const { error } = await supabase.from('courier_documents').insert({ courier_id: uid, doc_type: type, storage_path: path, cnh_expires_at: extra?.cnh_expires_at ?? null });
        if (error) throw error;
        setDocs((d) => ({ ...d, [type]: true }));
      }
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };

  const next = async () => {
    setErr(null);
    if (step === 0) {
      if (!profile?.avatar_path) return setErr('Envie sua foto de perfil');
      if (!docs.selfie) return setErr('Envie a selfie de identificação');
    }
    if (step === 1) {
      if (!docs.cnh) {
        if (!pendingCnh) return setErr('Envie a foto da CNH');
        if (!cnhExpiry || new Date(cnhExpiry) < new Date()) return setErr('Informe a validade da CNH (não pode estar vencida)');
        await upload('cnh', pendingCnh, { cnh_expires_at: cnhExpiry });
      }
      if (!docs.vehicle_document) return setErr('Envie o documento do veículo (CRLV)');
    }
    if (step === 2) {
      if (!moto.brand || !moto.model || !moto.color) return setErr('Preencha marca, modelo e cor');
      const y = Number(moto.year);
      if (!y || y < 1980 || y > new Date().getFullYear() + 1) return setErr('Ano inválido');
      if (!isValidPlate(moto.plate)) return setErr('Placa inválida');
      setBusy(true);
      const row = { courier_id: uid, brand: moto.brand.trim(), model: moto.model.trim(), year: y, color: moto.color.trim(), plate: maskPlate(moto.plate) };
      const { error } = vehicle ? await supabase.from('courier_vehicles').update(row).eq('courier_id', uid) : await supabase.from('courier_vehicles').insert(row);
      setBusy(false);
      if (error) return setErr(error.code === '23505' ? 'Esta placa já está cadastrada' : errorMessage(error));
    }
    if (step === 3) {
      if (pix.key.trim().length < 3 || pix.holder.trim().length < 3) return setErr('Informe a chave Pix e o titular');
      setBusy(true);
      try {
        await rpc('courier_update_payout_info', { p_key_type: pix.type, p_key: pix.key, p_holder: pix.holder });
        await rpc('courier_submit_for_review');
        await reload();
      } catch (e) { setErr(errorMessage(e)); }
      setBusy(false);
      return;
    }
    setStep((s) => s + 1);
  };

  const titles = ['Fotos', 'Documentos', 'Sua moto', 'Recebimento'];
  return (
    <div className="min-h-dvh bg-white">
      <div className="mx-auto max-w-md px-6 pb-10 pt-6 safe-top">
        <Logo size={28} />
        {courier.approval_status === 'rejected' && (
          <div className="mt-5"><Alert tone="red" icon={<XCircle className="h-5 w-5" />}>Cadastro não aprovado{courier.approval_notes ? `: ${courier.approval_notes}` : ''}. Corrija e envie novamente.</Alert></div>
        )}
        <h1 className="mt-6 text-3xl font-extrabold">{titles[step]}</h1>
        <p className="mt-1 text-brand-muted">Cadastro de entregador · etapa {step + 2} de 5</p>
        <div className="mt-5"><Steps total={4} current={step} /></div>
        <AnimatePresence mode="wait">
          <motion.div key={step} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} className="mt-6 space-y-3">
            {step === 0 && (
              <>
                <FileBox label="Foto de perfil (rosto visível)" done={!!profile?.avatar_path} onFile={(f) => upload('avatar', f)} capture="user" />
                <FileBox label="Selfie para identificação" done={docs.selfie} onFile={(f) => upload('selfie', f)} capture="user" />
                <p className="text-xs text-brand-muted">As fotos ficam em ambiente privado e só são usadas para verificação e identificação nas entregas.</p>
              </>
            )}
            {step === 1 && (
              <>
                {!docs.cnh ? (
                  <>
                    <FileBox label={pendingCnh ? `CNH selecionada: ${pendingCnh.name}` : 'Foto da CNH (aberta, frente e verso)'} done={false} onFile={setPendingCnh} accept="image/*,application/pdf" capture="environment" />
                    <Field label="Validade da CNH"><Input type="date" value={cnhExpiry} onChange={(e) => setCnhExpiry(e.target.value)} /></Field>
                  </>
                ) : <FileBox label="CNH" done onFile={() => undefined} />}
                <FileBox label="Documento do veículo (CRLV)" done={docs.vehicle_document} onFile={(f) => upload('vehicle_document', f)} accept="image/*,application/pdf" />
              </>
            )}
            {step === 2 && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Marca"><Input value={moto.brand} onChange={(e) => setMoto({ ...moto, brand: e.target.value })} placeholder="Honda" /></Field>
                  <Field label="Modelo"><Input value={moto.model} onChange={(e) => setMoto({ ...moto, model: e.target.value })} placeholder="CG 160" /></Field>
                  <Field label="Ano"><Input inputMode="numeric" maxLength={4} value={moto.year} onChange={(e) => setMoto({ ...moto, year: e.target.value.replace(/\D/g, '') })} /></Field>
                  <Field label="Cor"><Input value={moto.color} onChange={(e) => setMoto({ ...moto, color: e.target.value })} /></Field>
                </div>
                <Field label="Placa"><Input value={moto.plate} onChange={(e) => setMoto({ ...moto, plate: maskPlate(e.target.value) })} placeholder="ABC1D23" className="font-mono uppercase tracking-widest" /></Field>
              </>
            )}
            {step === 3 && (
              <>
                <Field label="Tipo de chave Pix">
                  <Select value={pix.type} onChange={(e) => setPix({ ...pix, type: e.target.value })}>
                    <option value="cpf">CPF</option><option value="cnpj">CNPJ</option><option value="email">E-mail</option><option value="phone">Telefone</option><option value="evp">Chave aleatória</option>
                  </Select>
                </Field>
                <Field label="Chave Pix"><Input value={pix.key} onChange={(e) => setPix({ ...pix, key: e.target.value })} /></Field>
                <Field label="Nome do titular"><Input value={pix.holder} onChange={(e) => setPix({ ...pix, holder: e.target.value })} /></Field>
                <p className="text-xs text-brand-muted">Os repasses dos seus ganhos são enviados para esta chave.</p>
              </>
            )}
          </motion.div>
        </AnimatePresence>
        {err && <div className="mt-4"><Alert tone="red">{err}</Alert></div>}
        <div className="mt-7 flex gap-3">
          {step > 0 && <Button variant="outline" size="lg" onClick={() => setStep((s) => s - 1)}>Voltar</Button>}
          <Button size="lg" block loading={busy} onClick={next}>{step === 3 ? 'Enviar para análise' : 'Continuar'}</Button>
        </div>
      </div>
    </div>
  );
}
