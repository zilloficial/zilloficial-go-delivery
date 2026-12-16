import crypto from 'node:crypto';
import { config, env } from './config';

/**
 * 2FA TOTP (RFC 6238) sem dependência: HMAC-SHA1, passo de 30 s, 6 dígitos,
 * janela ±1 passo. O segredo NUNCA fica em texto puro no banco: é cifrado
 * com AES-256-GCM. A chave vem de TOTP_ENCRYPTION_KEY (recomendado, >=32
 * caracteres) ou, sem ela, é derivada do JWT_SECRET com separação de
 * domínio — trocar o JWT_SECRET sem definir a chave própria invalida os
 * segredos 2FA guardados (usuário reativa), nunca vaza o segredo.
 */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = (): string => base32Encode(crypto.randomBytes(20));

export function totpCode(secretB32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16)
    | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 1_000_000).padStart(6, '0');
}

export const currentStep = (nowMs = Date.now()): number => Math.floor(nowMs / 30_000);

/** Passo aceito ou null. Janela ±1; quem chama grava last_used_step e
 *  recusa passo <= último usado (anti-replay do mesmo código). */
export function verifyTotp(secretB32: string, code: string, nowMs = Date.now()): number | null {
  const clean = code.replace(/\D/g, '');
  if (clean.length !== 6) return null;
  const step = currentStep(nowMs);
  for (const s of [step, step - 1, step + 1]) {
    const expected = Buffer.from(totpCode(secretB32, s));
    const given = Buffer.from(clean);
    if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) return s;
  }
  return null;
}

export function otpauthUrl(secretB32: string, email: string): string {
  const label = encodeURIComponent(`GO Delivery:${email}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent('GO Delivery')}`
    + '&algorithm=SHA1&digits=6&period=30';
}

// ------------------------------------------------- segredo cifrado no banco
function encryptionKey(): Buffer {
  const dedicated = env('TOTP_ENCRYPTION_KEY');
  const material = dedicated && dedicated.length >= 32 ? dedicated : `go-delivery-totp:${config.jwtSecret}`;
  return crypto.createHash('sha256').update(material).digest();
}

export function encryptSecret(plainB32: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plainB32, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'),
    enc.toString('base64url')].join('.');
}

export function decryptSecret(stored: string): string | null {
  try {
    const [v, iv, tag, enc] = stored.split('.');
    if (v !== 'v1' || !iv || !tag || !enc) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(enc, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null; // chave trocada/adulterado: trata como 2FA indisponível, nunca vaza
  }
}

// ------------------------------------------------------ códigos de recuperação
/** 8 códigos de uso único; no banco só o SHA-256 (como refresh/reset). */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: 8 }, () => {
    const raw = base32Encode(crypto.randomBytes(10)).slice(0, 16);
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  });
}
export const normalizeRecoveryCode = (code: string): string =>
  code.toUpperCase().replace(/[^A-Z2-7]/g, '');
