import { useEffect, useState } from 'react';
import { supabase } from './supabase';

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

export async function uploadFile(bucket: string, path: string, file: File, opts: { compress?: boolean; upsert?: boolean } = {}) {
  const body = opts.compress !== false && file.type.startsWith('image/') ? await compressImage(file) : file;
  const contentType = body instanceof File ? body.type : 'image/jpeg';
  const { error } = await supabase.storage.from(bucket).upload(path, body, { upsert: opts.upsert ?? false, contentType });
  if (error) throw new Error(error.message);
  return path;
}

export function publicUrl(bucket: string, path: string | null | undefined) {
  if (!path) return null;
  return supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}

/** URL assinada com expiração (arquivos privados). */
export function useSignedUrl(bucket: string, path: string | null | undefined, expiresIn = 600) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!path) { setUrl(null); return; }
    supabase.storage.from(bucket).createSignedUrl(path, expiresIn).then(({ data }) => { if (alive) setUrl(data?.signedUrl ?? null); });
    return () => { alive = false; };
  }, [bucket, path, expiresIn]);
  return url;
}
