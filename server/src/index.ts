import { gate } from './access';
import fs from 'node:fs';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { config } from './config';
import { runMigrations } from './db';
import { ApiError } from './errors';
import { startEventListener } from './events';
import { vapidPublicKey } from './push';
import { accountRoutes } from './routes/account';
import { adminRoutes } from './routes/admin';
import { callSoundRoutes } from './routes/callSound';
import { communityRoutes } from './routes/community';
import { authRoutes } from './routes/auth';
import { courierRoutes } from './routes/courier';
import { deliveryRoutes } from './routes/deliveries';
import { integrationRoutes } from './routes/integration';
import { occurrenceRoutes } from './routes/occurrences';
import { eventRoutes } from './routes/events';
import { fileRoutes } from './routes/files';
import { merchantRoutes } from './routes/merchant';
import { monetizationRoutes } from './routes/monetization';
import { publicRoutes } from './routes/public';
import { releaseRoutes } from './routes/releases';
import { supportRoutes } from './routes/support';
import { aiRoutes } from './routes/ai';
import { webhookRoutes } from './routes/webhooks';
import { startWorkers } from './workers';

async function main(): Promise<void> {
  const app = Fastify({
    logger: true,
    trustProxy: (_address: string, hop: number) => hop < Number(process.env.GO_PROXY_HOPS ?? 1), // Shard Cloud fica atrás de proxy; req.ip = X-Forwarded-For
    bodyLimit: 1024 * 1024,
  });

  // JSON com corpo cru guardado (assinatura HMAC do webhook de verificação)
  // e corpo vazio aceito (POSTs sem payload).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as unknown as { rawBody?: string }).rawBody = body as string;
    if (!body || (body as string).trim() === '') return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError(400, 'invalid_body', 'JSON inválido.'), undefined);
    }
  });

  // CORS fail-closed: sem APP_ALLOWED_ORIGINS só o app de produção entra
  // (config.DEFAULT_ALLOWED_ORIGINS). Origem fora da lista não recebe
  // Access-Control-Allow-Origin — o navegador bloqueia a leitura.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin ?? '';
    if (config.allowedOrigins.includes('*')) {
      reply.header('Access-Control-Allow-Origin', '*');
    } else if (origin && config.allowedOrigins.includes(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
    }
    reply.header('Access-Control-Allow-Headers', 'authorization, content-type, idempotency-key, x-go-device, x-go-api-key');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    reply.header('Vary', 'Origin');
    if (req.method === 'OPTIONS') return reply.code(204).send();
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).send({ error: err.code, message: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) {
      return reply.code(413).send({ error: 'file_too_large', message: 'Arquivo acima do limite.' });
    }
    if (status && status < 500) {
      return reply.code(status).send({ error: 'invalid_body', message: 'Requisição inválida.' });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal_error', message: 'Algo deu errado. Tente novamente.' });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'Rota não encontrada.' }));

  await app.register(multipart, { limits: { files: 1 } });

  app.addHook('onRequest', gate);
  app.get('/access/check', async (_,reply) => { reply.header('Cache-Control','no-store'); return { ok: true }; });
  publicRoutes(app);
  authRoutes(app);
  accountRoutes(app);
  merchantRoutes(app);
  monetizationRoutes(app);
  courierRoutes(app);
  deliveryRoutes(app);
  integrationRoutes(app);
  occurrenceRoutes(app);
  webhookRoutes(app);
  fileRoutes(app);
  eventRoutes(app);
  adminRoutes(app);
  callSoundRoutes(app);
  communityRoutes(app);
  releaseRoutes(app);
  supportRoutes(app);
  aiRoutes(app);

  fs.mkdirSync(config.uploadDir, { recursive: true });
  await runMigrations((m) => app.log.info(m));
  // Push sem cadastro manual: gera/guarda o par VAPID já na subida (só o
  // fato de estar ativo vai para o log, nunca as chaves).
  app.log.info(`web push ${await vapidPublicKey() ? 'ativo' : 'indisponível nesta subida'}`);
  startEventListener((m) => app.log.info(m));
  startWorkers((m) => app.log.info(m));

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
