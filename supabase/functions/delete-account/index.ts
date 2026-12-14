// Exclusão de conta (LGPD): anonimiza dados pessoais, apaga documentos e desativa o login.
// Registros financeiros e de entregas são mantidos (obrigação legal/contábil) sem dados pessoais.
import { handler, HttpError, json, requireUser, serviceClient } from '../_shared/http.ts';

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const user = await requireUser(req);
  const { confirm } = await req.json().catch(() => ({}));
  if (confirm !== 'EXCLUIR') throw new HttpError(400, 'confirmation_required');
  const db = serviceClient();

  const col = user.role === 'merchant' ? 'merchant_id' : 'courier_id';
  const { count } = await db.from('deliveries').select('id', { count: 'exact', head: true }).eq(col, user.id)
    .in('status', ['awaiting_payment', 'searching', 'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning']);
  if ((count ?? 0) > 0) throw new HttpError(409, 'active_deliveries', 'Finalize ou cancele as entregas em andamento antes de excluir a conta');

  if (user.role === 'courier') {
    const { data: w } = await db.from('wallets').select('available_cents, pending_cents').eq('courier_id', user.id).single();
    if ((w?.available_cents ?? 0) + (w?.pending_cents ?? 0) > 0) {
      throw new HttpError(409, 'balance_pending', 'Você ainda tem saldo a receber. Aguarde o repasse antes de excluir a conta.');
    }
    const { data: docs } = await db.storage.from('courier-documents').list(user.id);
    if (docs?.length) await db.storage.from('courier-documents').remove(docs.map((d) => `${user.id}/${d.name}`));
    await db.from('courier_documents').delete().eq('courier_id', user.id);
    await db.from('courier_locations').delete().eq('courier_id', user.id);
    await db.from('couriers').update({ is_online: false, pix_key: null, pix_holder_name: null, approval_status: 'rejected' }).eq('id', user.id);
  }
  const { data: avatars } = await db.storage.from('avatars').list(user.id);
  if (avatars?.length) await db.storage.from('avatars').remove(avatars.map((a) => `${user.id}/${a.name}`));

  await db.from('push_subscriptions').delete().eq('user_id', user.id);
  await db.from('profiles').update({
    full_name: 'Conta excluída', cpf: null, phone: null, email: null, birth_date: null, avatar_path: null, deleted_at: new Date().toISOString(),
  }).eq('id', user.id);
  await db.from('audit_logs').insert({ actor_id: user.id, action: 'account.delete', entity: 'profiles', entity_id: user.id });
  await db.auth.admin.deleteUser(user.id, true); // soft delete: e-mail liberado, login bloqueado
  return json(req, { deleted: true });
}));
