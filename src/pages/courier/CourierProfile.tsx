import { useEffect, useState } from 'react';
import { BadgeCheck, Bell, Bike, ChevronRight, FileCheck2, KeyRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar, BottomNav, courierNav, Page } from '@/components/layout';
import { useNotifications } from '@/hooks/useNotifications';
import { CourierHero } from './ui';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
import { useSignedUrl } from '@/lib/storage';
import { apiPatch, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidPhone, maskPhone, onlyDigits } from '@/lib/format';
import { AccountSettings } from '../shared/AccountSettings';

export default function CourierProfile() {
  const { profile, refreshProfile } = useAuth();
  const { courier, vehicle, reload } = useCourier();
  const { unread } = useNotifications();
  const avatar = useSignedUrl('avatars', profile?.avatar_path);
  const [phone, setPhone] = useState('');
  const [pix, setPix] = useState({ type: 'cpf', key: '', holder: '' });
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPhone(maskPhone(profile?.phone ?? '')); }, [profile]);
  useEffect(() => { if (courier) setPix({ type: courier.pix_key_type ?? 'cpf', key: courier.pix_key ?? '', holder: courier.pix_holder_name ?? '' }); }, [courier]);

  const save = async () => {
    if (!isValidPhone(phone)) return setMsg({ tone: 'red', text: 'WhatsApp inválido' });
    setBusy(true); setMsg(null);
    try {
      await apiPatch('/me', { phone: onlyDigits(phone) });
      await apiPut('/courier/me/payout-info', {
        pix_key_type: pix.type, pix_key: pix.key, pix_holder_name: pix.holder,
        key_type: pix.type, key: pix.key, holder_name: pix.holder,
      });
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
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-extrabold">{profile?.full_name}</p>
            <p className="text-sm text-white/60">{profile?.email}</p>
            <p className="mt-1 flex items-center gap-1 text-sm font-semibold text-emerald-400">
              <BadgeCheck className="h-4 w-4" />{courier?.approval_status === 'approved' ? 'Cadastro aprovado' : 'Cadastro em análise'}
            </p>
          </div>
        </div>
      </CourierHero>
      <Page className="pt-4">
        <Card className="divide-y divide-black/5 p-2">
          <Link to="/entregador/notificacoes" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-orange-50 text-brand-orange"><Bell className="h-5 w-5" /></span>
            <span className="flex-1 font-semibold">Notificações</span>
            {unread > 0 && <span className="grid h-6 min-w-6 place-items-center rounded-full bg-brand-orange px-1.5 text-xs font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <div className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-orange-50 text-brand-orange"><FileCheck2 className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Documentos</span>
              <span className="block text-xs text-brand-muted">{courier?.approval_status === 'approved' ? 'CNH e documento do veículo aprovados' : 'Em análise pela equipe'}</span>
            </span>
            {courier?.approval_status === 'approved' && <BadgeCheck className="h-5 w-5 text-emerald-600" />}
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
              <div className="rounded-2xl bg-brand-bg p-3"><dt className="text-[11px] text-brand-muted">Placa</dt><dd className="font-mono text-sm font-bold">{vehicle.plate}</dd></div>
              <div className="rounded-2xl bg-brand-bg p-3"><dt className="text-[11px] text-brand-muted">Modelo</dt><dd className="truncate text-sm font-bold">{vehicle.model}</dd></div>
              <div className="rounded-2xl bg-brand-bg p-3"><dt className="text-[11px] text-brand-muted">Ano</dt><dd className="text-sm font-bold">{vehicle.year}</dd></div>
            </dl>
          </Card>
        ) : (
          <Card><p className="text-sm text-brand-muted">Nenhum veículo cadastrado.</p></Card>
        )}

        <h2 className="mb-2 mt-6 font-display text-lg font-extrabold">Dados de recebimento</h2>
        <Card className="space-y-4">
          <Field label="WhatsApp"><Input value={phone} onChange={(e) => setPhone(maskPhone(e.target.value))} /></Field>
          <p className="flex items-center gap-2 pt-2 font-semibold"><KeyRound className="h-4 w-4 text-brand-orange" />Dados para recebimento</p>
          <Field label="Tipo de chave">
            <Select value={pix.type} onChange={(e) => setPix({ ...pix, type: e.target.value })}>
              <option value="cpf">CPF</option><option value="cnpj">CNPJ</option><option value="email">E-mail</option><option value="phone">Telefone</option><option value="evp">Chave aleatória</option>
            </Select>
          </Field>
          <Field label="Chave Pix"><Input value={pix.key} onChange={(e) => setPix({ ...pix, key: e.target.value })} /></Field>
          <Field label="Titular"><Input value={pix.holder} onChange={(e) => setPix({ ...pix, holder: e.target.value })} /></Field>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Button block loading={busy} onClick={save}>Salvar</Button>
        </Card>
        <AccountSettings />
      </Page>
      <BottomNav items={courierNav} />
    </div>
  );
}
