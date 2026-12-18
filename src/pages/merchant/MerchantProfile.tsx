import { useEffect, useState } from 'react';
import { Camera, ChevronRight, Headset, MapPin, PlugZap, Star, Users } from 'lucide-react';
import { Avatar, BottomNav, merchantNav, Page } from '@/components/layout';
import { CourierHero as GoHero } from '@/pages/courier/ui';
import { Alert, Button, Card, Field, Input, Sheet, Textarea } from '@/components/ui';
import { LocationPicker } from '@/components/map/LocationPicker';
import { useAuth } from '@/context/AuthProvider';
import { useMerchant } from '@/hooks/useMerchant';
import { apiPatch, apiPost, apiPut } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { publicUrl, uploadFile, useSignedUrl } from '@/lib/storage';
import { isValidPhone, maskCEP, maskPhone, onlyDigits } from '@/lib/format';
import type { LatLng } from '@/lib/geo';
import { AccountSettings } from '../shared/AccountSettings';
import { Link } from 'react-router-dom';
import { useSupportUnread } from '@/hooks/useSupportUnread';

export default function MerchantProfile() {
  const { profile, refreshProfile } = useAuth();
  const { merchant, address, reload } = useMerchant();
  const [form, setForm] = useState({ trade_name: '', business_phone: '', full_name: '', phone: '', what_sells: '' });
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [addrOpen, setAddrOpen] = useState(false);
  const supportUnread = useSupportUnread();

  useEffect(() => {
    if (merchant && profile) setForm({ trade_name: merchant.trade_name, business_phone: maskPhone(merchant.business_phone ?? ''), full_name: profile.full_name, phone: maskPhone(profile.phone ?? ''), what_sells: merchant.what_sells ?? '' });
  }, [merchant, profile]);

  const save = async () => {
    if (form.trade_name.trim().length < 2) return setMsg({ tone: 'red', text: 'Nome do estabelecimento inválido' });
    if (form.phone && !isValidPhone(form.phone)) return setMsg({ tone: 'red', text: 'WhatsApp inválido' });
    setSaving(true); setMsg(null);
    try {
      await Promise.all([
        apiPatch('/merchant/me', { trade_name: form.trade_name.trim(), business_phone: onlyDigits(form.business_phone) || null, ...(form.what_sells.trim().length >= 3 ? { what_sells: form.what_sells.trim() } : {}) }),
        apiPatch('/me', { full_name: form.full_name.trim(), phone: onlyDigits(form.phone) || null }),
      ]);
      setMsg({ tone: 'green', text: 'Dados atualizados.' });
      reload(); refreshProfile();
    } catch (e) {
      setMsg({ tone: 'red', text: errorMessage(e) });
    }
    setSaving(false);
  };

  const onLogo = async (file?: File) => {
    if (!file) return;
    try {
      const path = await uploadFile('merchant-logos', `${profile!.id}/logo-${Date.now()}.jpg`, file);
      await apiPatch('/merchant/me', { logo_path: path });
      reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };

  const storefrontUrl = useSignedUrl('merchant-documents', merchant?.storefront_path);
  const onStorefront = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Tamanho máximo de 10 MB.');
      const path = await uploadFile('merchant-documents', file.name, file, { compress: false });
      await apiPost('/merchant/me/storefront', { path });
      setMsg({ tone: 'green', text: 'Foto da fachada atualizada.' });
      reload();
    } catch (e) { setMsg({ tone: 'red', text: errorMessage(e) }); }
  };

  return (
    <div className="min-h-dvh bg-white">
      <GoHero wide title="Minha conta" subtitle="Dados da loja e endereço de coleta" />
      <Page wide>
        <Card className="flex items-center gap-4">
          <label className="relative cursor-pointer">
            <Avatar url={publicUrl('merchant-logos', merchant?.logo_path)} name={merchant?.trade_name} size={72} />
            <span className="absolute -bottom-1 -right-1 grid h-7 w-7 place-items-center rounded-full bg-brand-black text-white"><Camera className="h-3.5 w-3.5" /></span>
            <input type="file" accept="image/*" className="hidden" onChange={(e) => onLogo(e.target.files?.[0])} />
          </label>
          <div><p className="font-display text-lg font-bold">{merchant?.trade_name}</p><p className="text-sm text-brand-muted">{profile?.email}</p></div>
        </Card>

        <div className="mt-4 grid items-start gap-4 lg:grid-cols-2"><Card className="space-y-4">
          <Field label="Nome do estabelecimento"><Input value={form.trade_name} onChange={(e) => setForm({ ...form, trade_name: e.target.value })} /></Field>
          <Field label="Telefone comercial"><Input value={form.business_phone} onChange={(e) => setForm({ ...form, business_phone: maskPhone(e.target.value) })} /></Field>
          <Field label="O que a loja vende" hint="Ex.: lanches, pizzas e bebidas; roupas femininas; ração e acessórios pet"><Textarea value={form.what_sells} maxLength={300} rows={2} onChange={(e) => setForm({ ...form, what_sells: e.target.value })} /></Field>
          <Field label="Responsável"><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
          <Field label="WhatsApp"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: maskPhone(e.target.value) })} /></Field>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          <Button block loading={saving} onClick={save}>Salvar alterações</Button>
        </Card>
        <div className="space-y-4">
        {['approved', 'legacy'].includes(merchant?.document_status ?? '') && (
        <Card>
          <p className="font-semibold">Foto da fachada da loja</p>
          <p className="text-sm text-brand-muted">Ajuda a equipe GOLEVA a reconhecer sua loja. Só você e a equipe autorizada veem.</p>
          {storefrontUrl && <img src={storefrontUrl} alt="Foto da fachada da loja" className="mt-3 max-h-56 w-full rounded-2xl object-cover" />}
          <label className="mt-3 block cursor-pointer text-center font-bold text-brand-orange">
            {merchant?.storefront_path ? 'Trocar foto da fachada' : 'Enviar foto da fachada'}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => onStorefront(e.target.files?.[0])} />
          </label>
        </Card>)}
        <Card>
          <div className="flex items-start gap-3">
            <MapPin className="mt-0.5 h-5 w-5 text-brand-orange" />
            <div className="flex-1">
              <p className="font-semibold">Endereço de coleta padrão</p>
              <p className="text-sm text-brand-muted">{address ? `${address.street}, ${address.number} - ${address.district}, ${address.city}/${address.state}` : 'Não cadastrado'}</p>
            </div>
          </div>
          <Button variant="outline" block className="mt-3" onClick={() => setAddrOpen(true)}>{address ? 'Alterar endereço' : 'Cadastrar endereço'}</Button>
        </Card>

        <Card className="p-2">
          <Link to="/lojista/suporte" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Headset className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Suporte GOLEVA</span>
              <span className="block text-xs text-brand-muted">Chat ao vivo com a plataforma</span>
            </span>
            {supportUnread > 0 && <span className="grid h-6 min-w-6 place-items-center rounded-full bg-brand-orange px-1.5 text-xs font-bold text-white">{supportUnread > 9 ? '9+' : supportUnread}</span>}
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
        </Card>
        <Card className="p-2">
          <Link to="/lojista/integracao" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><PlugZap className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Integração de pedidos</span>
              <span className="block text-xs text-brand-muted">Seu sistema envia o pedido pronto — você só chama o entregador</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
        </Card>
        <Card className="divide-y divide-black/5 p-2">
          <Link to="/lojista/comunidade" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Users className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Comunidade</span>
              <span className="block text-xs text-brand-muted">Ideias e sugestões — só lojistas</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
          <Link to="/lojista/comunidade#avaliar-app" className="flex items-center gap-3 p-3">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Star className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="block font-semibold">Avaliar a GOLEVA</span>
              <span className="block text-xs text-brand-muted">Estrelas e comentário direto para a equipe GOLEVA</span>
            </span>
            <ChevronRight className="h-5 w-5 text-brand-muted" />
          </Link>
        </Card>

        <AccountSettings />
        </div></div>
      </Page>
      <AddressSheet open={addrOpen} onClose={() => setAddrOpen(false)} initial={address ? { lat: address.lat, lng: address.lng } : null} onSaved={() => { setAddrOpen(false); reload(); }} />
      <BottomNav items={merchantNav} action={{ to: '/lojista?nova=1', label: 'Chamar motoboy' }} />
    </div>
  );
}

function AddressSheet({ open, onClose, initial, onSaved }: { open: boolean; onClose: () => void; initial: LatLng | null; onSaved: () => void }) {
  const [point, setPoint] = useState<LatLng | null>(initial);
  const [f, setF] = useState({ cep: '', street: '', number: '', district: '', city: '', state: '', complement: '', reference: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!point || onlyDigits(f.cep).length !== 8 || !f.street || !f.number || !f.district || !f.city || f.state.length !== 2) return setErr('Preencha todos os campos obrigatórios e marque no mapa.');
    setBusy(true); setErr(null);
    try {
      await apiPut('/merchant/me/address', {
        cep: onlyDigits(f.cep), street: f.street.trim(), number: f.number.trim(), district: f.district.trim(),
        city: f.city.trim(), state: f.state.toUpperCase(), complement: f.complement.trim() || null,
        reference: f.reference.trim() || null, lat: point.lat, lng: point.lng,
      });
      onSaved();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <Sheet open={open} onClose={onClose} title="Endereço de coleta" full>
      <div className="space-y-3">
        <LocationPicker value={point} onChange={setPoint} onPlace={(p) => setF((s) => ({ ...s, cep: maskCEP(p.cep), street: p.street, number: p.number, district: p.district, city: p.city, state: p.state }))} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="CEP"><Input value={f.cep} onChange={(e) => setF({ ...f, cep: maskCEP(e.target.value) })} /></Field>
          <Field label="Número"><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
        </div>
        <Field label="Rua"><Input value={f.street} onChange={(e) => setF({ ...f, street: e.target.value })} /></Field>
        <div className="grid grid-cols-[1fr_1fr_70px] gap-3">
          <Field label="Bairro"><Input value={f.district} onChange={(e) => setF({ ...f, district: e.target.value })} /></Field>
          <Field label="Cidade"><Input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
          <Field label="UF"><Input maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })} /></Field>
        </div>
        <Field label="Complemento"><Input value={f.complement} onChange={(e) => setF({ ...f, complement: e.target.value })} /></Field>
        <Field label="Ponto de referência"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        {err && <Alert tone="red">{err}</Alert>}
        <Button block size="lg" loading={busy} onClick={save}>Salvar como ponto padrão</Button>
      </div>
    </Sheet>
  );
}
