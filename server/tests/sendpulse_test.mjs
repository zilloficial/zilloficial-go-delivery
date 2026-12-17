import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';

// Config mínima antes de importar o módulo (config exige DATABASE_URL/JWT).
process.env.DATABASE_URL ??= 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET ??= 'segredo-de-teste-com-mais-de-32-caracteres-ok';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const { smtpSettings, smtpConfigured, buildMessage, sendViaSmtp, passwordResetMail, confirmEmailMail } =
  await import('../dist/mail.js');

test('sem credencial no ambiente, SMTP desligado (comportamento atual)', () => {
  for (const k of ['SMTP_USER', 'SMTP_PASS', 'SMTP_PASSWORD', 'MAIL_FROM', 'SMTP_FROM']) delete process.env[k];
  assert.equal(smtpConfigured(), false);
  assert.equal(smtpSettings(), null);
});

test('padrões oficiais SendPulse: smtp-pulse.com:465 SSL', () => {
  process.env.SMTP_USER = 'login-smtp@exemplo.com';
  process.env.SMTP_PASS = 'senha-smtp-de-teste';
  process.env.MAIL_FROM = 'contato@goleva.com.br';
  delete process.env.SMTP_HOST; delete process.env.SMTP_PORT; delete process.env.SMTP_SECURE;
  const s = smtpSettings();
  assert.equal(s.host, 'smtp-pulse.com');
  assert.equal(s.port, 465);
  assert.equal(s.implicitTls, true);
  process.env.SMTP_PORT = '587';
  assert.equal(smtpSettings().implicitTls, false);
  delete process.env.SMTP_PORT;
});

test('templates em português com link único e sem pedir senha', () => {
  const reset = passwordResetMail('a@b.com', 'https://godelivery.shardweb.app/nova-senha?token=abc');
  assert.match(reset.subject, /Redefinir sua senha/);
  assert.match(reset.text, /nova-senha\?token=abc/);
  assert.match(reset.html, /nunca pede sua senha/);
  const confirm = confirmEmailMail('a@b.com', 'https://godelivery.shardweb.app/confirmar-email?token=xyz');
  assert.match(confirm.subject, /Confirme seu e-mail/);
  assert.match(confirm.text, /confirmar-email\?token=xyz/);
});

test('layout base GO nos dois templates (mascote, botão, rodapé de contato)', () => {
  const reset = passwordResetMail('a@b.com', 'https://www.goleva.com.br/nova-senha?token=abc');
  const confirm = confirmEmailMail('a@b.com', 'https://www.goleva.com.br/confirmar-email?token=xyz');
  for (const mail of [reset, confirm]) {
    assert.match(mail.html, /https:\/\/www\.goleva\.com\.br\/mascote\/go_0(3_acenando|7_atendimento)\.webp/);
    assert.match(mail.html, /alt="Mascote da GO Delivery/);
    assert.match(mail.html, /mailto:contato@goleva\.com\.br/);
    assert.match(mail.html, /www\.goleva\.com\.br/);
    assert.match(mail.html, /width="600"/);
    assert.match(mail.text, /contato@goleva\.com\.br/);
  }
  assert.match(reset.html, /Criar nova senha/);
  assert.match(reset.html, /vale por 1 hora/);
  assert.match(confirm.html, /Confirmar e-mail/);
  assert.match(confirm.html, /vale por 24 horas/);
});

test('cabeçalho sem injeção de linha', () => {
  const s = smtpSettings();
  const raw = buildMessage(s, { to: 'a@b.com', subject: 'Oi\r\nBcc: x@y.com', text: 't', html: '<p>t</p>' });
  assert.doesNotMatch(raw, /\r\nBcc:/);
});

test('diálogo SMTP completo contra servidor simulado', async () => {
  const received = [];
  const server = net.createServer((socket) => {
    socket.write('220 simulado ESMTP\r\n');
    let dataMode = false;
    socket.on('data', (chunk) => {
      const text = chunk.toString();
      received.push(text);
      if (dataMode) {
        if (text.includes('\r\n.\r\n') || text.endsWith('\r\n.\r\n')) { dataMode = false; socket.write('250 OK queued\r\n'); }
        return;
      }
      for (const line of text.split('\r\n').filter(Boolean)) {
        if (line.startsWith('EHLO')) socket.write('250-simulado\r\n250 AUTH LOGIN\r\n');
        else if (line === 'AUTH LOGIN') socket.write('334 VXNlcm5hbWU6\r\n');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) socket.write('250 OK\r\n');
        else if (line === 'DATA') { dataMode = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (line === 'QUIT') socket.write('221 Bye\r\n');
        else socket.write('334 UGFzc3dvcmQ6\r\n'); // usuário, depois senha
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const settings = { ...smtpSettings(), host: '127.0.0.1', port, implicitTls: true };
  await sendViaSmtp(settings, passwordResetMail('cliente@exemplo.com', 'https://godelivery.shardweb.app/nova-senha?token=segredo123'),
    (s) => net.connect({ host: s.host, port: s.port }));
  server.close();
  const all = received.join('');
  assert.match(all, /AUTH LOGIN/);
  assert.match(all, /MAIL FROM:<contato@goleva.com.br>/);
  assert.match(all, /RCPT TO:<cliente@exemplo\.com>/);
  // Corpo vai em base64: token não aparece em claro fora do conteúdo do e-mail.
  assert.match(all, /Content-Type: multipart\/alternative/);
});

test('fluxos ligados no auth sem vazar token nem travar teste', () => {
  const auth = read('../src/routes/auth.ts');
  assert.match(auth, /sendMail\(passwordResetMail\(email, resetUrl\)\)/);
  assert.match(auth, /\/auth\/confirm-email/);
  assert.match(auth, /\/auth\/resend-confirmation/);
  assert.match(auth, /@teste\.godelivery\.app/);
  assert.match(auth, /!row\.email_confirmed_at && !row\.is_test_account/);
  assert.doesNotMatch(auth, /log\.(info|warn)\([^)]*token/);
  assert.match(read('../migrations/20261224_email_sendpulse.sql'), /email_confirmation_tokens/);
});
