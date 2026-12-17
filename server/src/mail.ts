import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { env } from './config';

/**
 * E-mail transacional via SMTP da SendPulse (decisão do dono 2026-12-16).
 * Servidor oficial: smtp-pulse.com — 465 SSL implícito, 587/2525 STARTTLS.
 * Credenciais só por variável de ambiente do servidor (SMTP_USER/SMTP_PASS,
 * criadas em SendPulse > SMTP > Configurações > Geral; a senha SMTP NÃO é a
 * senha da conta). Sem credencial/remetente, nada é enviado e o app mantém o
 * comportamento honesto atual (conta nasce confirmada, forgot responde igual).
 * Nenhum segredo/token vai para log.
 */
export interface SmtpSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  fromName: string;
  /** true = TLS implícito (465); false = STARTTLS (587/2525). */
  implicitTls: boolean;
}

export function smtpSettings(): SmtpSettings | null {
  const user = env('SMTP_USER');
  const pass = env('SMTP_PASS') ?? env('SMTP_PASSWORD');
  const from = env('MAIL_FROM') ?? env('SMTP_FROM');
  if (!user || !pass || !from) return null;
  const port = Number(env('SMTP_PORT') ?? 465);
  return {
    host: env('SMTP_HOST') ?? 'smtp-pulse.com',
    port: Number.isFinite(port) && port > 0 ? port : 465,
    user,
    pass,
    from,
    fromName: env('MAIL_FROM_NAME') ?? 'GO Delivery',
    implicitTls: env('SMTP_SECURE') ? env('SMTP_SECURE') === 'true' : port === 465,
  };
}

export function smtpConfigured(): boolean {
  return smtpSettings() !== null;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const headerSafe = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** MIME multipart/alternative (texto + HTML), UTF-8 em base64. */
export function buildMessage(settings: SmtpSettings, msg: MailMessage): string {
  const boundary = `go-${crypto.randomBytes(12).toString('hex')}`;
  const lines = [
    `From: ${headerSafe(settings.fromName)} <${headerSafe(settings.from)}>`,
    `To: <${headerSafe(msg.to)}>`,
    `Subject: =?UTF-8?B?${b64(headerSafe(msg.subject))}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(16).toString('hex')}@${headerSafe(settings.from).split('@')[1] ?? 'godelivery'}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(msg.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(msg.html),
    `--${boundary}--`,
    '',
  ];
  return lines.join('\r\n');
}

type Socket = net.Socket | tls.TLSSocket;

/** Diálogo SMTP mínimo: EHLO, STARTTLS quando aplicável, AUTH LOGIN, DATA. */
export function sendViaSmtp(
  settings: SmtpSettings,
  msg: MailMessage,
  connect: (s: SmtpSettings) => Socket = defaultConnect,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let socket = connect(settings);
    let buffer = '';
    let step = 0;
    let upgraded = settings.implicitTls;
    const fail = (e: Error) => { try { socket.destroy(); } catch { /* já fechado */ } reject(e); };
    const timer = setTimeout(() => fail(new Error('smtp_timeout')), 20_000);

    const commands: Array<() => string> = [
      () => `EHLO ${settings.from.split('@')[1] ?? 'godelivery'}`,
      () => (upgraded ? `AUTH LOGIN` : 'STARTTLS'),
      () => b64(settings.user),
      () => b64(settings.pass),
      () => `MAIL FROM:<${settings.from}>`,
      () => `RCPT TO:<${msg.to}>`,
      () => 'DATA',
      () => `${buildMessage(settings, msg).replace(/^\./gm, '..')}\r\n.`,
      () => 'QUIT',
    ];

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        // Resposta multilinha: "250-..." continua, "250 ..." encerra.
        if (!/^\d{3} /.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (step === 0) {
          if (code !== 220) return fail(new Error(`smtp_greeting_${code}`));
        } else if (step === 2 && !upgraded) {
          // Resposta ao STARTTLS: sobe o TLS e recomeça o EHLO.
          if (code !== 220) return fail(new Error(`smtp_starttls_${code}`));
          upgraded = true;
          step = 0;
          const plain = socket as net.Socket;
          plain.removeListener('data', onData);
          socket = tls.connect({ socket: plain, servername: settings.host }, () => {
            socket.write(`${commands[0]()}\r\n`);
            step = 1;
          });
          socket.on('data', onData);
          socket.on('error', fail);
          return;
        } else if (code >= 400) {
          return fail(new Error(`smtp_${code}`));
        }
        if (step >= commands.length) {
          clearTimeout(timer);
          socket.end();
          return resolve();
        }
        socket.write(`${commands[step]()}\r\n`);
        step += 1;
      }
    };
    socket.on('data', onData);
    socket.on('error', fail);
  });
}

function defaultConnect(s: SmtpSettings): Socket {
  return s.implicitTls
    ? tls.connect({ host: s.host, port: s.port, servername: s.host })
    : net.connect({ host: s.host, port: s.port });
}

/** Envia se o SMTP estiver configurado; retorna false sem lançar se não estiver. */
export async function sendMail(msg: MailMessage): Promise<boolean> {
  const settings = smtpSettings();
  if (!settings) return false;
  await sendViaSmtp(settings, msg);
  return true;
}

// ------------------------------------------------------------ templates GO
function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f6f6f6;font-family:Arial,Helvetica,sans-serif;color:#111">
<div style="max-width:520px;margin:24px auto;background:#fff;border-radius:16px;padding:32px">
<p style="font-size:22px;font-weight:800;margin:0 0 16px">GO <span style="color:#FF5A00">Delivery</span></p>
<h1 style="font-size:20px;margin:0 0 12px">${title}</h1>
${bodyHtml}
<p style="font-size:12px;color:#666;margin-top:24px">Se você não pediu este e-mail, pode ignorá-lo. A GO Delivery nunca pede sua senha por e-mail.</p>
</div></body></html>`;
}

const button = (url: string, label: string) =>
  `<p style="margin:20px 0"><a href="${url}" style="background:#FF5A00;color:#fff;text-decoration:none;font-weight:700;padding:14px 22px;border-radius:12px;display:inline-block">${label}</a></p>
<p style="font-size:13px;color:#444">Ou copie e cole este endereço no navegador:<br>${url}</p>`;

export function passwordResetMail(to: string, url: string): MailMessage {
  return {
    to,
    subject: 'Redefinir sua senha — GO Delivery',
    text: `Você pediu para redefinir sua senha da GO Delivery.\n\nAbra este link (vale por 1 hora e só pode ser usado uma vez):\n${url}\n\nSe não foi você, ignore este e-mail.`,
    html: layout('Redefinir sua senha',
      `<p>Você pediu para redefinir sua senha. O link vale por <strong>1 hora</strong> e só pode ser usado uma vez.</p>${button(url, 'Criar nova senha')}`),
  };
}

export function confirmEmailMail(to: string, url: string): MailMessage {
  return {
    to,
    subject: 'Confirme seu e-mail — GO Delivery',
    text: `Confirme seu e-mail para ativar sua conta GO Delivery.\n\nAbra este link (vale por 24 horas e só pode ser usado uma vez):\n${url}\n\nSe não foi você, ignore este e-mail.`,
    html: layout('Confirme seu e-mail',
      `<p>Confirme seu e-mail para ativar sua conta. O link vale por <strong>24 horas</strong> e só pode ser usado uma vez.</p>${button(url, 'Confirmar e-mail')}`),
  };
}
