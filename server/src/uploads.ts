import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { ApiError } from './errors';

/**
 * Buckets espelhando o Storage original (migrations 0003 do Supabase):
 * limites, MIME permitidos e quem pode ler. Bytes em disco local
 * (UPLOAD_DIR/<bucket>/<path>); metadados na tabela files.
 */
export interface BucketConfig {
  maxBytes: number;
  mimeTypes: string[];
  publicRead: boolean;
}

export const BUCKETS: Record<string, BucketConfig> = {
  splash: { maxBytes: 8 * 1024 * 1024, mimeTypes: ['image/jpeg','image/png','image/webp'], publicRead:true },
  avatars: { maxBytes: 5 * 1024 * 1024, mimeTypes: ['image/jpeg', 'image/png', 'image/webp'], publicRead: false },
  'merchant-logos': { maxBytes: 2 * 1024 * 1024, mimeTypes: ['image/jpeg', 'image/png', 'image/webp'], publicRead: true },
  'merchant-documents': {
    maxBytes: 10 * 1024 * 1024,
    mimeTypes: ['image/jpeg','image/png','image/webp','application/pdf'],
    publicRead: false,
  },
  'courier-documents': {
    maxBytes: 10 * 1024 * 1024,
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    publicRead: false,
  },
  'delivery-proofs': { maxBytes: 8 * 1024 * 1024, mimeTypes: ['image/jpeg', 'image/png', 'image/webp'], publicRead: false },
  // Toque de chamada trocado pelo Admin; leitura pública (é só um som).
  'call-sounds': { maxBytes: 3 * 1024 * 1024, mimeTypes: ['audio/mpeg', 'audio/ogg', 'audio/wav'], publicRead: true },
};

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
  'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
};

/** Confere os magic bytes (o MIME declarado pelo cliente não é confiável). */
export function sniffMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buf.length >= 3 && buf.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  return null;
}

/** Caminho seguro dentro do bucket: segmentos [A-Za-z0-9._-], sem '..' nem absolutos. */
export function sanitizePath(raw: string): string {
  const clean = raw.replace(/^\/+/, '');
  const segments = clean.split('/');
  if (
    segments.length < 1 || segments.length > 4 ||
    segments.some((s) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) || s.includes('..'))
  ) {
    throw new ApiError(400, 'invalid_path', 'Caminho de arquivo inválido.');
  }
  return segments.join('/');
}

export function diskPath(bucket: string, filePath: string): string {
  // Defesa em profundidade: caminhos vindos do banco (avatar_path/logo_path
  // antigos) nunca podem escapar da pasta do bucket nem atravessar para a
  // pasta de outro usuário com '..'.
  if (!/^[a-z][a-z-]*$/.test(bucket)
      || filePath.split('/').some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) {
    throw new ApiError(400, 'invalid_path', 'Caminho de arquivo inválido.');
  }
  const base = path.resolve(config.uploadDir, bucket);
  const full = path.resolve(base, filePath);
  if (!full.startsWith(base + path.sep)) {
    throw new ApiError(400, 'invalid_path', 'Caminho de arquivo inválido.');
  }
  return full;
}

export async function writeFileToDisk(bucket: string, filePath: string, buf: Buffer): Promise<void> {
  const full = diskPath(bucket, filePath);
  await fs.promises.mkdir(path.dirname(full), { recursive: true });
  await fs.promises.writeFile(full, buf);
}

export async function removeFileFromDisk(bucket: string, filePath: string): Promise<void> {
  // Caminho legado inválido (ex.: com '..') é ignorado, nunca seguido.
  let full: string;
  try { full = diskPath(bucket, filePath); } catch { return; }
  await fs.promises.unlink(full).catch(() => undefined);
}

export function generatedPath(ownerSegment: string, mime: string): string {
  return `${ownerSegment}/${crypto.randomUUID()}.${EXT_BY_MIME[mime] ?? 'bin'}`;
}

// ------------------------------------------------ token curto de leitura
// Sem URL assinada do Supabase: token HMAC (JWT_SECRET) amarrado a
// bucket+path+expiração, para <img> e para o provedor de verificação.
function fileTokenSignature(bucket: string, filePath: string, exp: number): string {
  return crypto.createHmac('sha256', config.jwtSecret)
    .update(`file:${bucket}/${filePath}:${exp}`).digest('base64url');
}

export function signFileToken(bucket: string, filePath: string, ttlSeconds = 600): { token: string; expires_at: string } {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return {
    token: `${exp}.${fileTokenSignature(bucket, filePath, exp)}`,
    expires_at: new Date(exp * 1000).toISOString(),
  };
}

export function verifyFileToken(bucket: string, filePath: string, token: string): boolean {
  const [expStr, sig] = token.split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now() || !sig) return false;
  const expected = fileTokenSignature(bucket, filePath, exp);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function fileUrl(bucket: string, filePath: string, withToken = false, ttlSeconds = 600): string {
  const base = `/files/${bucket}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
  if (!withToken) return base;
  return `${base}?token=${signFileToken(bucket, filePath, ttlSeconds).token}`;
}
