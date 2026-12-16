import { Client } from 'pg';
import type { FastifyReply } from 'fastify';
import { config } from './config';
import { sendPushForNotification } from './push';

/**
 * Realtime via LISTEN/NOTIFY (escolha documentada no README): triggers em
 * migrations/0003_events.sql emitem payload mínimo no canal 'go_events' a
 * cada COMMIT; aqui traduzimos para eventos SSE por usuário. O cliente
 * recebe ids/status e refaz a leitura pela API (fonte da verdade).
 *
 * Eventos: notification.created, delivery.updated, offer.created,
 * offer.updated, wallet.updated, payment.updated, delivery.location.updated.
 */
interface NotifyPayload {
  table: string;
  op: 'INSERT' | 'UPDATE' | 'DELETE';
  id: string | null;
  user_id: string | null;
  merchant_id: string | null;
  courier_id: string | null;
  delivery_id: string | null;
  status: string | null;
  type: string | null;
}

interface Subscriber {
  userId: string;
  reply: FastifyReply;
  /** Plantão de suporte: recebe ping de mensagem nova (payload sem texto). */
  isSupport?: boolean;
}

const subscribers = new Set<Subscriber>();

function eventName(p: NotifyPayload): string | null {
  switch (p.table) {
    case 'notifications': return 'notification.created';
    case 'deliveries': return 'delivery.updated';
    case 'delivery_offers': return p.op === 'INSERT' ? 'offer.created' : 'offer.updated';
    case 'delivery_locations': return 'delivery.location.updated';
    case 'payments': return 'payment.updated';
    case 'wallets': return 'wallet.updated';
    case 'support_messages': return 'support.message';
    default: return null;
  }
}

/** Destinatários por tabela: o trigger herda merchant/courier da entrega
 *  para linhas ligadas a ela, mas oferta é só do motoboy ofertado e
 *  pagamento é só do lojista — não vazar status para a outra parte. */
export function eventRecipients(p: NotifyPayload): Set<string> {
  const ids = new Set<string>();
  const add = (id: string | null) => { if (id) ids.add(id); };
  switch (p.table) {
    case 'notifications': add(p.user_id); break;
    case 'delivery_offers': add(p.courier_id); break;
    case 'payments': add(p.merchant_id); break;
    case 'wallets': add(p.courier_id); break;
    case 'deliveries':
    case 'delivery_locations': add(p.merchant_id); add(p.courier_id); break;
    default: break;
  }
  return ids;
}

function dispatch(p: NotifyPayload): void {
  const name = eventName(p);
  if (!name) return;
  const to = eventRecipients(p);
  // Chat de suporte: dono da conversa + plantão (quem tem a permissão).
  // O payload não leva o texto; a leitura é pela API, que confere acesso.
  if (p.table === 'support_messages' && p.user_id) to.add(p.user_id);
  const data = JSON.stringify({
    id: p.id, delivery_id: p.delivery_id, status: p.status, type: p.type,
  });
  for (const sub of subscribers) {
    if (!to.has(sub.userId) && !(p.table === 'support_messages' && sub.isSupport)) continue;
    try {
      sub.reply.raw.write(`event: ${name}\ndata: ${data}\n\n`);
    } catch {
      subscribers.delete(sub);
    }
  }
  // Push acompanha a notificação (substitui o Database Webhook send-push).
  if (p.table === 'notifications' && p.id) {
    sendPushForNotification(p.id).catch(() => undefined);
  }
}

export function addSubscriber(userId: string, reply: FastifyReply, isSupport = false): () => void {
  const sub: Subscriber = { userId, reply, isSupport };
  subscribers.add(sub);
  return () => subscribers.delete(sub);
}

let listenClient: Client | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;

/** Conexão dedicada de LISTEN com reconexão automática (backoff fixo de 5 s). */
export function startEventListener(log: (msg: string) => void): void {
  const connect = async () => {
    const client = new Client({ connectionString: config.databaseUrl });
    listenClient = client;
    client.on('notification', (msg) => {
      if (msg.channel !== 'go_events' || !msg.payload) return;
      try {
        dispatch(JSON.parse(msg.payload) as NotifyPayload);
      } catch {
        /* payload inesperado: ignora */
      }
    });
    client.on('error', (err) => {
      log(`LISTEN go_events erro: ${err.message}; reconectando em 5s`);
      scheduleReconnect();
    });
    try {
      await client.connect();
      await client.query('listen go_events');
      log('LISTEN go_events ativo (SSE + push)');
    } catch (err) {
      log(`LISTEN go_events falhou: ${(err as Error).message}; reconectando em 5s`);
      scheduleReconnect();
    }
  };
  const scheduleReconnect = () => {
    if (reconnectTimer) return;
    listenClient?.end().catch(() => undefined);
    listenClient = null;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, 5000);
    reconnectTimer.unref();
  };
  void connect();
}
