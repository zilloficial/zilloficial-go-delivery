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
/**
 * Layout base único dos e-mails transacionais (identidade GO: laranja vivo,
 * preto e branco, botão largo arredondado, mascote de pé sobre o chão
 * laranja do cabeçalho). HTML seguro para e-mail: tabelas + CSS inline,
 * 600px responsivo, imagens com URL absoluta pública e alt text.
 * As artes do mascote já vivem em public/mascote/ e são servidas pelo front publicado.
 */
const SITE_URL = 'https://www.goleva.com.br';
const CONTACT_EMAIL = 'contato@goleva.com.br';

const esc = (s: string) => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

interface TemplateOptions {
  preheader: string;
  title: string;
  introHtml: string;
  /** Ex.: "Vale por 1 hora e só pode ser usado uma vez." */
  validity: string;
  buttonLabel: string;
  url: string;
  /** Arquivo em public/mascote/ (mascote de corpo inteiro, fundo transparente). */
  mascot: string;
  mascotAlt: string;
}

function layout(o: TemplateOptions): string {
  const url = esc(o.url);
  const year = new Date().getFullYear();
  return `<!doctype html>
<html lang="pt-BR" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(o.title)} — GO Delivery</title>
<style>
  @media only screen and (max-width:620px){
    .go-container{width:100%!important;border-radius:0!important}
    .go-pad{padding-left:22px!important;padding-right:22px!important}
    .go-title{font-size:24px!important}
    .go-mascot{width:76px!important;height:auto!important}
    .go-wordmark{font-size:26px!important}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#FFF3EA;font-family:Arial,Helvetica,sans-serif;color:#161616">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(o.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#FFF3EA">
<tr><td align="center" style="padding:28px 12px">
<table role="presentation" class="go-container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:#FFFFFF;border-radius:24px;overflow:hidden">
  <!-- Cabeçalho preto: marca à esquerda, mascote de pé sobre o chão laranja -->
  <tr><td style="background:#111111;padding:0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr>
      <td class="go-pad" valign="middle" style="padding:26px 8px 22px 36px">
        <p class="go-wordmark" style="margin:0;font-size:32px;line-height:1;font-weight:800;letter-spacing:-.5px;color:#FFFFFF">GO <span style="color:#FF6A00">Delivery</span></p>
        <p style="margin:8px 0 0;font-size:14px;line-height:1.45;color:#D8D8D8">Entregas rápidas para a sua loja,<br>direto pelo aplicativo.</p>
      </td>
      <td valign="bottom" align="right" style="padding:14px 30px 0 0;font-size:0;line-height:0">
        <img class="go-mascot" src="${SITE_URL}/mascote/${o.mascot}" width="96" alt="${esc(o.mascotAlt)}" style="display:block;width:96px;height:auto;border:0">
      </td>
    </tr>
    </table>
  </td></tr>
  <!-- Chão do mascote -->
  <tr><td style="background:#FF6A00;font-size:0;line-height:0;height:8px">&nbsp;</td></tr>
  <!-- Corpo -->
  <tr><td class="go-pad" style="padding:34px 36px 8px">
    <h1 class="go-title" style="margin:0 0 14px;font-size:27px;line-height:1.2;font-weight:800;color:#111111">${esc(o.title)}</h1>
    <p style="margin:0;font-size:16px;line-height:1.65;color:#333333">${o.introHtml}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0">
      <tr><td style="background:#FFF1E6;border:1px solid #FFD9BE;border-radius:14px;padding:13px 16px;font-size:14px;line-height:1.5;color:#7A3A00">
        <strong style="color:#C24E00">⏱ ${esc(o.validity)}</strong>
      </td></tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0">
      <tr><td align="center" bgcolor="#FF6A00" style="border-radius:16px">
        <a href="${url}" target="_blank" style="display:block;padding:17px 24px;font-size:17px;font-weight:800;color:#FFFFFF;text-decoration:none;border-radius:16px">${esc(o.buttonLabel)}</a>
      </td></tr>
    </table>
    <p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#666666">Se o botão não funcionar, copie e cole este endereço no navegador:<br>
      <a href="${url}" target="_blank" style="color:#C24E00;word-break:break-all">${url}</a>
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 0">
      <tr><td style="background:#F6F6F6;border-radius:14px;padding:14px 16px;font-size:13px;line-height:1.6;color:#555555">
        Se você não pediu este e-mail, pode ignorá-lo com segurança. A GO Delivery <strong>nunca pede sua senha por e-mail</strong>.
      </td></tr>
    </table>
  </td></tr>
  <!-- Rodapé -->
  <tr><td class="go-pad" style="padding:26px 36px 30px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td style="border-top:1px solid #EEEEEE;padding-top:18px;font-size:13px;line-height:1.7;color:#777777">
        Precisa de ajuda? Fale com a gente: <a href="mailto:${CONTACT_EMAIL}" style="color:#C24E00;font-weight:700;text-decoration:none">${CONTACT_EMAIL}</a><br>
        <a href="${SITE_URL}" target="_blank" style="color:#111111;font-weight:700;text-decoration:none">www.goleva.com.br</a> · GO Delivery — Sorriso/MT<br>
        <span style="color:#AAAAAA">© ${year} GO Delivery. Você recebeu este e-mail porque tem uma conta ou pediu uma ação no aplicativo.</span>
      </td></tr>
    </table>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

const textFooter = `\n\nPrecisa de ajuda? ${CONTACT_EMAIL}\n${SITE_URL} — GO Delivery, Sorriso/MT`;

export function passwordResetMail(to: string, url: string): MailMessage {
  return {
    to,
    subject: 'Redefinir sua senha — GO Delivery',
    text: `Você pediu para redefinir sua senha da GO Delivery.\n\nAbra este link (vale por 1 hora e só pode ser usado uma vez):\n${url}\n\nSe não foi você, ignore este e-mail. A GO Delivery nunca pede sua senha por e-mail.${textFooter}`,
    html: layout({
      preheader: 'Link para criar uma nova senha da sua conta GO Delivery.',
      title: 'Redefinir sua senha',
      introHtml: 'Você pediu para redefinir a senha da sua conta. Toque no botão abaixo para criar uma nova senha.',
      validity: 'Este link vale por 1 hora e só pode ser usado uma vez.',
      buttonLabel: 'Criar nova senha',
      url,
      mascot: 'go_07_atendimento.webp',
      mascotAlt: 'Mascote da GO Delivery com fone de atendimento, de pé sobre o chão laranja',
    }),
  };
}

export function confirmEmailMail(to: string, url: string): MailMessage {
  return {
    to,
    subject: 'Confirme seu e-mail — GO Delivery',
    text: `Confirme seu e-mail para ativar sua conta GO Delivery.\n\nAbra este link (vale por 24 horas e só pode ser usado uma vez):\n${url}\n\nSe não foi você, ignore este e-mail. A GO Delivery nunca pede sua senha por e-mail.${textFooter}`,
    html: layout({
      preheader: 'Confirme seu e-mail para ativar sua conta GO Delivery.',
      title: 'Confirme seu e-mail',
      introHtml: 'Falta só um passo para ativar sua conta na GO Delivery. Toque no botão abaixo para confirmar este endereço de e-mail.',
      validity: 'Este link vale por 24 horas e só pode ser usado uma vez.',
      buttonLabel: 'Confirmar e-mail',
      url,
      mascot: 'go_03_acenando.webp',
      mascotAlt: 'Mascote da GO Delivery acenando, de pé sobre o chão laranja',
    }),
  };
}
