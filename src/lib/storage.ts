import { useEffect, useState } from 'react';
import { api, fetchPrivateFileUrl, fileUrl } from './api';

/** Reduz a imagem no navegador antes do upload (economiza dados móveis). */
export async function compressImage(file: File, maxSide = 1600, quality = 0.82): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file;
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file;
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return await new Promise((res) => canvas.toBlob((b) => res(b ?? file), 'image/jpeg', quality));
}

/**
 * Envia o arquivo para POST /uploads/:bucket (multipart, campo `file`) e
 * devolve o path definido pelo servidor. O `path` sugerido pelo cliente é
 * mantido só como nome de arquivo; quem manda é a resposta { path }.
 */
export async function uploadFile(bucket: string, path: string, file: File, opts: { compress?: boolean; upsert?: boolean } = {}) {
  void opts.upsert;
  const body = opts.compress !== false && file.type.startsWith('image/') ? await compressImage(file) : file;
  const filename = path.split('/').pop() || file.name || 'arquivo';
  const form = new FormData();
  form.append('file', body, filename);
  const res = await api<{ path: string }>(`/uploads/${encodeURIComponent(bucket)}`, { method: 'POST', formData: form });
  return res.path;
}

/** URL pública de leitura (logo do lojista): GET /files/:bucket/<path>. */
export function publicUrl(bucket: string, path: string | null | undefined) {
  if (!path) return null;
  return fileUrl(bucket, path);
}

/**
 * Arquivo privado (avatar, comprovante): baixa com Bearer e expõe blob URL.
 * Mantém o nome histórico do hook; não há mais URL assinada.
 */
export function useSignedUrl(bucket: string, path: string | null | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    if (!path) { setUrl(null); return; }
    fetchPrivateFileUrl(bucket, path)
      .then((u) => {
        objectUrl = u;
        if (alive) setUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => { if (alive) setUrl(null); });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bucket, path]);
  return url;
}
