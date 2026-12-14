import { useEffect, useState } from 'react';
import { BadgeCheck, Bike, KeyRound } from 'lucide-react';
import { Avatar, BottomNav, courierNav, Page, PageHeader } from '@/components/layout';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
import { useSignedUrl } from '@/lib/storage';
import { supabase } from '@/lib/supabase';
import { rpc } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { isValidPhone, maskPhone, onlyDigits } from '@/lib/format';
import { AccountSettings } from '../shared/AccountSettings';

export default function CourierProfile() {
  const { profile, refreshProfile } = useAuth();
  const { courier, vehicle, reload } = useCourier();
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
      const { error } = await supabase.from('profiles').update({ phone: onlyDigits(phone) }).eq('id', profile!.id);
      if (error) throw error;
      await rpc('courier_update_payout_info', { p_key_type: pix.type, p_key: pix.key, p_holder: pix.holder });
      setMsg({ tone: 'green', text: 'Dados atualizados.' });
      refreshProfile(); reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <div className="min-h-dvh bg-white">
      <PageHeader title="Perfil" />
      <Page>
        <Card className="flex items-center gap-4">
          <Avatar url={avatar} name={profile?.full_name} size={72} />
          <div>
            <p className="font-display text-lg font-bold">{profile?.full_name}</p>
            <p className="flex items-center gap-1 text-sm text-emerald-700"><BadgeCheck className="h-4 w-4" />{courier?.approval_status === 'approved' ? 'Cadastro aprovado' : 'Em análise'}</p>
          </div>
        </Card>
        {vehicle && (
          <Card className="mt-4 flex items-center gap-3">
            <Bike className="h-6 w-6 text-brand-orange" />
            <div className="flex-1"><p className="font-semibold">{vehicle.brand} {vehicle.model} · {vehicle.year}</p><p className="text-sm text-brand-muted">{vehicle.color}</p></div>
            <span className="rounded-lg bg-brand-black px-2 py-1 font-mono text-sm font-bold tracking-widest text-white">{vehicle.plate}</span>
          </Card>
        )}
        <Card className="mt-4 space-y-4">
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
