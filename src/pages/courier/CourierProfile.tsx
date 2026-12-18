import { useEffect, useState } from 'react';
import { AlertTriangle, BadgeCheck, Bell, Bike, ChevronRight, Crown, FileCheck2, KeyRound, Headset, Star, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar, BottomNav, courierAction, courierNav, Page } from '@/components/layout';
import { Mascot } from '@/components/brand';
import { useNotifications } from '@/hooks/useNotifications';
import { useSupportUnread } from '@/hooks/useSupportUnread';
import { CourierHero } from './ui';
import { Alert, Button, Card, Field, Input, Textarea } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
import { useSignedUrl } from '@/lib/storage';
import { apiGet, apiPatch, apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidPhone, maskCPF, maskPhone, onlyDigits } from '@/lib/format';
import { AccountSettings } from '../shared/AccountSettings';

export default function CourierProfile() {
  const { profile, refreshProfile } = useAuth();
  const { courier, vehicle, reload } = useCourier();
  const { unread } = useNotifications();
  const supportUnread = useSupportUnread();
  const avatar = useSignedUrl('avatars', profile?.avatar_path);
  const [phone, setPhone] = useState('');
  const [pixRequest, setPixRequest] = useState('');
  const [pixNewKey, setPixNewKey] = useState('');
  const [pixStatus, setPixStatus] = useState<{ status: string; resolution_note: string | null } | null>(null);
  const loadPixStatus = () => {
    apiGet<{ request: typeof pixStatus }>('/courier/me/pix-change-request')
      .then((r) => setPixStatus(r.request)).catch(() => undefined);
  };
  useEffect(loadPixStatus, []);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPhone(maskPhone(profile?.phone ?? '')); }, [profile]);

  const save = async () => {
    if (!isValidPhone(phone)) return setMsg({ tone: 'red', text: 'WhatsApp inválido' });
    setBusy(true); setMsg(null);
    try {
      await apiPatch('/me', { phone: onlyDigits(phone) });
      setMsg({ tone: 'green', text: 'Dados atualizados.' });
      refreshProfile(); reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <div className="min-h-dvh bg-white">
      <CourierHero title="Minha conta">
        <div className="flex items-center gap-4">
          <Avatar url={avatar} name={profile?.full_name} size={64} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-lg font-extrabold">{profile?.full_name}</p>
            <p className="truncate text-sm text-white/60">{profile?.email}</p>
            <p className="mt-1 flex items-center gap-1 text-sm font-semibold text-emerald-400">
              <BadgeCheck className="h-4 w-4 shrink-0" />{courier?.approval_status === 'approved' ? 'Cadastro aprovado' : 'Cadastro em análise'}
            </p>
          </div>
          <Mascot art="entregador-perfil" className="h-28 shrink-0 sm:h-32 md:h-40" />
        </div>
      </CourierHero>
      <Page className="pt-4">
        <Card className="divide-y divide-black/5 p-2">
          <Link to="/entregador/notificacoes" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Bell className="h-5 w-5" /></span>
            <span className="flex-1 font-semibold">Notificações</span>
            {unread > 0 && <span className="grid h-6 min-w-6 place-items-center rounded-full bg-brand-orange px-1.5 text-xs font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <Link to="/entregador/ocorrencias" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><AlertTriangle className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Minhas ocorrências</span>
              <span className="block text-xs text-brand-muted">Chamados enviados ao lojista e respostas</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <Link to="/entregador/suporte" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Headset className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Suporte GOLEVA</span>
              <span className="block text-xs text-brand-muted">Chat ao vivo com a plataforma</span>
            </span>
            {supportUnread > 0 && <span className="grid h-6 min-w-6 place-items-center rounded-full bg-brand-orange px-1.5 text-xs font-bold text-white">{supportUnread > 9 ? '9+' : supportUnread}</span>}
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <Link to="/entregador/comunidade" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Users className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Comunidade</span>
              <span className="block text-xs text-brand-muted">Ideias e sugestões — só motoboys</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <Link to="/entregador/comunidade#avaliar-app" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Star className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Avaliar a GOLEVA</span>
              <span className="block text-xs text-brand-muted">Estrelas e comentário direto para a equipe GOLEVA</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <Link to="/entregador/assinatura" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Crown className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Minha Assinatura</span>
              <span className="block text-xs text-brand-muted">Plano, vencimento e pagamentos — 100% das entregas são suas</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <div className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><FileCheck2 className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Documentos</span>
              <span className="block text-xs text-brand-muted">{courier?.approval_status === 'approved' ? 'CNH e documento do veículo aprovados' : 'Em análise pela equipe'}</span>
            </span>
            {courier?.approval_status === 'approved' && <BadgeCheck className="h-5 w-5 text-emerald-700" />}
          </div>
        </Card>

        <h2 className="mb-2 mt-6 font-display text-lg font-extrabold">Meu veículo</h2>
        {vehicle ? (
          <Card>
            <div className="flex items-center gap-3">
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-black text-brand-yellow"><Bike className="h-6 w-6" /></span>
              <div className="flex-1">
                <p className="font-display font-extrabold">{vehicle.brand} {vehicle.model}</p>
                <p className="text-sm text-brand-muted">{vehicle.color} · {vehicle.year}</p>
              </div>
              <span className="rounded-lg bg-brand-black px-2.5 py-1.5 font-mono text-sm font-bold tracking-widest text-white">{vehicle.plate}</span>
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-2xl bg-brand-bg p-3"><dt className="text-caption text-brand-muted">Placa</dt><dd className="font-mono text-sm font-bold">{vehicle.plate}</dd></div>
              <div className="rounded-2xl bg-brand-bg p-3"><dt className="text-caption text-brand-muted">Modelo</dt><dd className="truncate text-sm font-bold">{vehicle.model}</dd></div>
              <div className="rounded-2xl bg-brand-bg p-3"><dt className="text-caption text-brand-muted">Ano</dt><dd className="text-sm font-bold">{vehicle.year}</dd></div>
            </dl>
          </Card>
        ) : (
          <Card><p className="text-sm text-brand-muted">Nenhum veículo cadastrado.</p></Card>
        )}

        <h2 className="mb-2 mt-6 font-display text-lg font-extrabold">Meus dados</h2>
        <Card className="space-y-4">
          <Field label="WhatsApp"><Input value={phone} onChange={(e) => setPhone(maskPhone(e.target.value))} /></Field>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Button block loading={busy} onClick={save}>Salvar</Button>
        </Card>
        <h2 className="mb-2 mt-6 font-display text-lg font-extrabold">Chave Pix</h2>
        <Card className="space-y-3">
          <p className="flex items-center gap-2 font-semibold"><KeyRound className="h-4 w-4 text-brand-orange" />
            {courier?.pix_key ? `CPF ${maskCPF(courier.pix_key)}` : 'Ainda não cadastrada'}</p>
          <p className="text-sm text-brand-muted">Sua chave Pix é o seu CPF, no seu nome. Ela não pode ser alterada por aqui: se precisar mudar, solicite abaixo e a equipe GOLEVA faz a alteração.</p>
          {pixStatus?.status === 'pending' && (
            <Alert tone="gray">Solicitação de alteração de Pix aguardando análise da equipe GOLEVA.</Alert>
          )}
          {pixStatus?.status === 'rejected' && (
            <Alert tone="red">Última solicitação não aprovada{pixStatus.resolution_note ? `: ${pixStatus.resolution_note}` : '.'}</Alert>
          )}
          <Field label="Nova chave Pix (seu CPF)">
            <Input value={pixNewKey} onChange={(e) => setPixNewKey(maskCPF(e.target.value))}
              inputMode="numeric" placeholder="000.000.000-00" />
          </Field>
          <Field label="Solicitar alteração da chave Pix">
            <Textarea value={pixRequest} onChange={(e) => setPixRequest(e.target.value)} maxLength={500}
              placeholder="Explique o que precisa mudar" />
          </Field>
          <Button variant="outline" block disabled={pixRequest.trim().length < 3} onClick={async () => {
            try {
              await apiPost('/courier/me/pix-change-request', {
                message: pixRequest.trim(),
                new_key: onlyDigits(pixNewKey) || undefined,
              });
              setPixRequest(''); setPixNewKey(''); loadPixStatus(); setMsg({ tone: 'green', text: 'Solicitação enviada para a equipe GOLEVA.' });
            } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
          }}>Enviar solicitação</Button>
        </Card>
        <AccountSettings />
      </Page>
      <BottomNav items={courierNav} action={courierAction} />
    </div>
  );
}
