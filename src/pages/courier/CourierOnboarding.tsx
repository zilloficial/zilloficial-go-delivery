import {useFeatureReleased} from '@/hooks/useAppVersion';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Camera, CheckCircle2, FileCheck2, Hourglass, LogOut, Upload, XCircle } from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import { FullScreenLoader } from '@/components/layout';
import { Alert, Button, Field, Input, Steps } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
import { useCapabilities } from '@/hooks/useCapabilities';
import { apiGet, apiPatch, apiPost, apiPut, unwrapList } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { uploadFile } from '@/lib/storage';
import { assertReadableFacePhoto } from '@/lib/photoQuality';
import { isValidCPF, isValidPlate, maskCPF, maskPlate, onlyDigits } from '@/lib/format';
import { cn } from '@/lib/cn';

const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Cuiaba'}).format(new Date());
type DocType = 'cnh' | 'vehicle_document' | 'selfie';

function FileBox({ label, done, onFile, accept = 'image/*', capture }: { label: string; done: boolean; onFile: (f: File) => void; accept?: string; capture?: 'user' | 'environment' }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-3 rounded-2xl border-2 border-dashed p-4 transition', done ? 'border-emerald-300 bg-emerald-50' : 'border-black/10 hover:bg-brand-bg')}>
      {done ? <CheckCircle2 className="h-6 w-6 text-emerald-700" /> : capture ? <Camera className="h-6 w-6 text-brand-orange" /> : <Upload className="h-6 w-6 text-brand-orange" />}
      <span className="flex-1 text-sm font-medium">{label}</span>
      <span className="text-xs text-brand-muted">{done ? 'Enviado' : 'Enviar'}</span>
      <input type="file" accept={accept} capture={capture} className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
    </label>
  );
}

export function StatusScreen({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  const { signOut } = useAuth();
  return (
    <div className="flex min-h-dvh flex-col bg-white px-6 safe-top [--safe-top-pad:1.5rem]">
      <div className="mx-auto flex w-full max-w-md items-center justify-between md:max-w-2xl"><Logo size={28} />
        <button onClick={signOut} className="flex items-center gap-1 text-sm text-brand-muted"><LogOut className="h-4 w-4" />Sair</button></div>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col md:max-w-2xl items-center justify-center pb-16 text-center">
        <Mascot art="corrida" className="h-60" />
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
  const strictDocs=useFeatureReleased('1.3.0');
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
    apiGet<unknown>('/courier/me/documents').then((data) => {
      const s = { cnh: false, vehicle_document: false, selfie: false };
      unwrapList<{ doc_type: DocType; cnh_expires_at?: string }>(data, 'documents').forEach((d) => { if (d.doc_type in s) s[d.doc_type] = d.doc_type!=='cnh'||(d.cnh_expires_at??'')>=today(); });
      setDocs(s);
    }).catch(() => undefined);
    setPix({ type: 'cpf', key: profile.cpf ?? '', holder: profile.full_name });
  }, [profile]);
  useEffect(() => { if (vehicle) setMoto({ ...vehicle, year: String(vehicle.year) }); }, [vehicle]);
  useEffect(() => { if (profile?.cpf) setPix({ type: 'cpf', key: profile.cpf, holder: profile.full_name }); }, [profile]);

  if (loading || !courier) return <FullScreenLoader />;
  if (courier.approval_status === 'approved' || courier.is_test_account) return <Navigate to="/entregador" replace />;
  if (courier.approval_status === 'in_review') {
    return (
      <StatusScreen icon={<Hourglass className="h-5 w-5" />} title="Cadastro em análise"
        text="Estamos verificando seus documentos. Você será notificado assim que for aprovado. Enquanto isso, ainda não é possível receber entregas.">
        {caps?.identity_verification && !verifySent && (
          <Button block onClick={async () => { try { await apiPost('/courier/me/verification'); setVerifySent(true); } catch (e) { setErr(errorMessage(e)); } }}>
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
      // Foto de rosto precisa ser legível: escura/borrada/sem rosto é recusada
      // aqui, com mensagem clara, antes de subir (revisão no admin continua).
      if (type === 'avatar' || type === 'selfie') await assertReadableFacePhoto(file);
      if (type === 'avatar') {
        const path = await uploadFile('avatars', `${uid}/avatar-${Date.now()}.jpg`, file);
        await apiPatch('/me', { avatar_path: path });
        await refreshProfile();
      } else {
        const ext = file.type === 'application/pdf' ? 'pdf' : 'jpg';
        const path = await uploadFile('courier-documents', `${uid}/${type}-${Date.now()}.${ext}`, file, { compress: ext === 'jpg' });
        await apiPost('/courier/me/documents', { doc_type: type, storage_path: path, cnh_expires_at: extra?.cnh_expires_at });
        setDocs((d) => ({ ...d, [type]: true }));
      }
      return true;
    } catch (e) { setErr(e instanceof Error ? e.message : errorMessage(e)); return false; }
    finally { setBusy(false); }
  };

  const next = async () => {
    setErr(null);
    if (step === 0) {
      if (!profile?.avatar_path) return setErr('Envie sua foto de perfil');
      if (!docs.selfie) return setErr(strictDocs?'Envie uma selfie com a CNH visível':'Envie a selfie de identificação');
    }
    if (step === 1) {
      if (!docs.cnh) {
        if (!pendingCnh) return setErr('Envie a foto da CNH');
        if (!cnhExpiry || cnhExpiry < today()) return setErr('Informe a validade da CNH (não pode estar vencida)');
        if (!await upload('cnh', pendingCnh, { cnh_expires_at: cnhExpiry })) return;
      }
      if (!docs.vehicle_document) return setErr('Envie o documento do veículo (CRLV)');
    }
    if (step === 2) {
      if (!moto.brand || !moto.model || !moto.color) return setErr('Preencha marca, modelo e cor');
      const y = Number(moto.year);
      if (!y || y < 1980 || y > new Date().getFullYear() + 1) return setErr('Ano inválido');
      if (!isValidPlate(moto.plate)) return setErr('Placa inválida');
      setBusy(true);
      try {
        await apiPut('/courier/me/vehicle', {
          brand: moto.brand.trim(), model: moto.model.trim(), year: y, color: moto.color.trim(), plate: maskPlate(moto.plate),
        });
      } catch (error) {
        setBusy(false);
        return setErr(errorMessage(error));
      }
      setBusy(false);
    }
    if (step === 3) {
      if (!isValidCPF(pix.key) || onlyDigits(pix.key) !== onlyDigits(profile?.cpf ?? '')) return setErr('Sua chave Pix precisa ser o CPF do seu cadastro');
      setBusy(true);
      try {
        await apiPut('/courier/me/payout-info', {
          pix_key_type: pix.type, pix_key: pix.key, pix_holder_name: pix.holder,
          key_type: pix.type, key: pix.key, holder_name: pix.holder, holder: pix.holder,
        });
        await apiPost('/courier/me/submit-for-review');
        await reload();
      } catch (e) { setErr(errorMessage(e)); }
      setBusy(false);
      return;
    }
    setStep((s) => s + 1);
  };

  const titles = ['Fotos', 'Documentos', 'Sua moto', 'Chave Pix'];
  return (
    <div className="min-h-dvh bg-white">
      <div className="mx-auto w-full max-w-md px-6 pb-10 safe-top [--safe-top-pad:1.5rem] md:max-w-2xl md:px-8">
        <div className="flex items-center justify-between rounded-4xl bg-brand-black p-5 text-white">
          <div>
            <Logo size={26} dark />
            <p className="mt-2 text-sm text-white/60">Complete seu cadastro para começar a entregar.</p>
          </div>
          <Mascot className="h-24 shrink-0" />
        </div>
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
                <FileBox label={strictDocs?'Selfie segurando a CNH aberta ao lado do rosto':'Selfie para identificação'} done={docs.selfie} onFile={(f) => upload('selfie', f)} capture="user" />
                <p className="text-xs text-brand-muted">Foto legível, em lugar claro, rosto de frente e sem capacete/boné cobrindo — foto escura ou borrada é recusada e pedimos outra. É essa foto que o lojista vê para reconhecer você na entrega. As fotos ficam em ambiente privado e só são usadas para verificação e identificação nas entregas.</p>
              </>
            )}
            {step === 1 && (
              <>
                {!docs.cnh ? (
                  <>
                    <FileBox label={pendingCnh ? `CNH selecionada: ${pendingCnh.name}` : 'Foto da CNH (aberta, frente e verso)'} done={false} onFile={setPendingCnh} accept="image/*,application/pdf" capture="environment" />
                    <Field label="Validade da CNH"><Input type="date" min={today()} value={cnhExpiry} onChange={(e) => setCnhExpiry(e.target.value)} /></Field>
                  </>
                ) : <FileBox label="CNH · toque para substituir" done onFile={file=>{setPendingCnh(file);setDocs(d=>({...d,cnh:false}));}} accept="image/*,application/pdf" />}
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
                <Field label="Chave Pix (seu CPF)"><Input value={maskCPF(pix.key)} readOnly /></Field>
                <Field label="Titular"><Input value={pix.holder} readOnly /></Field>
                <p className="text-xs text-brand-muted">A chave Pix é obrigatoriamente o seu CPF, no mesmo nome do cadastro. Depois de aprovado, ela só muda mediante solicitação à equipe GOLEVA.</p>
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
