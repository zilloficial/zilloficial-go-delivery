/**
 * Qualidade da foto de rosto do entregador (perfil/selfie).
 *
 * Validação básica e honesta, sem reconhecimento facial pago:
 *  - resolução mínima, brilho (escura/estourada), contraste e nitidez
 *    (variância do laplaciano) medidos na imagem no próprio aparelho;
 *  - se o navegador tiver FaceDetector (Chrome/Android), exige exatamente
 *    um rosto visível e ocupando parte razoável da foto.
 * Sem FaceDetector, vale a qualidade + a revisão no admin, que continua.
 */
export interface PhotoStats {
  width: number; height: number;
  /** brilho médio 0–255 */ brightness: number;
  /** desvio-padrão do brilho */ contrast: number;
  /** variância do laplaciano (nitidez) */ sharpness: number;
  /** rostos detectados; null = navegador sem FaceDetector */ faces: number | null;
  /** fração da largura ocupada pelo maior rosto (0–1); null sem detector */
  faceWidthRatio: number | null;
}

/** Retorna a mensagem do problema, ou null se a foto está legível. */
export function photoProblem(s: PhotoStats): string | null {
  if (Math.min(s.width, s.height) < 480) {
    return 'Foto muito pequena. Tire outra foto, de perto, com o rosto bem visível.';
  }
  if (s.brightness < 45) {
    return 'Foto muito escura — não dá para ver seu rosto. Tire outra em um lugar claro, de frente para a luz.';
  }
  if (s.brightness > 235) {
    return 'Foto estourada de luz — não dá para ver seu rosto. Tire outra longe do sol direto.';
  }
  if (s.contrast < 18) {
    return 'Foto sem contraste, rosto apagado. Tire outra em um lugar claro, com o rosto bem visível.';
  }
  if (s.sharpness < 60) {
    return 'Foto borrada. Segure firme, limpe a lente e tire outra com o rosto nítido.';
  }
  if (s.faces !== null && s.faces === 0) {
    return 'Não vimos seu rosto na foto. Tire outra de frente, sem boné/capacete cobrindo o rosto.';
  }
  if (s.faces !== null && s.faces > 1) {
    return 'A foto precisa mostrar só você. Tire outra sozinho, com o rosto bem visível.';
  }
  if (s.faceWidthRatio !== null && s.faceWidthRatio < 0.18) {
    return 'Seu rosto ficou muito longe na foto. Aproxime a câmera e tire outra.';
  }
  return null;
}

/** Analisa o arquivo no aparelho; lança Error com a mensagem se ilegível. */
export async function assertReadableFacePhoto(file: File): Promise<void> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Envie uma foto (imagem) do seu rosto, não um arquivo.');
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('Não conseguimos abrir essa foto. Tire outra e envie de novo.');
  const { width, height } = bitmap;

  // Amostra reduzida para medir brilho/contraste/nitidez sem travar o aparelho.
  const scale = Math.min(1, 320 / Math.max(width, height));
  const w = Math.max(2, Math.round(width * scale));
  const h = Math.max(2, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return; // sem canvas, não bloqueia: revisão no admin continua
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const g = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    gray[i] = g; sum += g;
  }
  const brightness = sum / (w * h);
  let varSum = 0;
  for (const g of gray) varSum += (g - brightness) ** 2;
  const contrast = Math.sqrt(varSum / (w * h));
  let lapSum = 0; let lapSq = 0; let lapN = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4 * gray[i];
      lapSum += lap; lapSq += lap * lap; lapN++;
    }
  }
  const lapMean = lapN ? lapSum / lapN : 0;
  const sharpness = lapN ? lapSq / lapN - lapMean * lapMean : 0;

  let faces: number | null = null;
  let faceWidthRatio: number | null = null;
  const FaceDetectorCtor = (window as unknown as {
    FaceDetector?: new (o?: object) => { detect: (src: ImageBitmap) => Promise<{ boundingBox: { width: number } }[]> };
  }).FaceDetector;
  if (FaceDetectorCtor) {
    try {
      const found = await new FaceDetectorCtor({ fastMode: true }).detect(bitmap);
      faces = found.length;
      faceWidthRatio = found.length
        ? Math.max(...found.map((f) => f.boundingBox.width)) / width
        : 0;
    } catch { faces = null; faceWidthRatio = null; }
  }
  bitmap.close?.();

  const problem = photoProblem({ width, height, brightness, contrast, sharpness, faces, faceWidthRatio });
  if (problem) throw new Error(problem);
}
