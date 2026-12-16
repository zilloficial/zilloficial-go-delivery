import { loadUser } from '../auth';
import { one, pool, tx } from '../db';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth';
import { addSubscriber } from '../events';

/**
 * GET /events — Server-Sent Events autenticado (Bearer). Eventos por usuário:
 * notification.created, delivery.updated, offer.created, offer.updated,
 * wallet.updated, payment.updated, delivery.location.updated.
 * Payload mínimo { id, delivery_id, status, type }: o cliente refaz a leitura
 * pela API. Heartbeat a cada 25 s mantém a conexão viva atrás de proxy.
 * (EventSource do navegador não manda header: use fetch + stream, ou o
 * front pode evoluir para token curto; o contrato aqui é Bearer.)
 */
export function eventRoutes(app: FastifyInstance): void {
  app.get('/events', { preHandler: requireAuth() }, async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(': conectado\n\n');
    // Plantonista recebe ping do chat de suporte (só ids; texto é pela API).
    const isSupport = req.user!.role === 'admin' && !!(await tx(req.user!.id, (db) =>
      one(db, `select 1 from public.admin_members
                where user_id = $1 and active
                  and (is_superadmin or 'support' = any(permissions))`, [req.user!.id])));
    const remove = addSubscriber(req.user!.id, reply, isSupport);
    const heartbeat = setInterval(async () => {
      try {
        if (!await loadUser(pool,req.user!.id)) { reply.raw.end(); return; }
        reply.raw.write(': ping\n\n');
      } catch {
        /* fechado */
      }
    }, 25_000);
    heartbeat.unref();
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      remove();
    });
    // Mantém a requisição aberta; o Fastify não deve encerrar a resposta.
    await new Promise<void>((resolve) => req.raw.on('close', resolve));
  });
}
