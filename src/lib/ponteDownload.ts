import { PONTE_INSTALADOR_BASE64, PONTE_INSTALADOR_NOME } from '@/assets/ponte-instalador';

/**
 * Download do instalador da ponte MySQL -> GO.
 * O zip viaja embutido em base64 (o repositório não aceita binário no
 * push) e é montado aqui como Blob — nenhum arquivo é buscado fora do app.
 */
export const PONTE_DOWNLOAD_NOME = PONTE_INSTALADOR_NOME;

export function ponteInstaladorBytes(): Uint8Array<ArrayBuffer> {
  const bin = atob(PONTE_INSTALADOR_BASE64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function baixarInstaladorPonte(): void {
  const blob = new Blob([ponteInstaladorBytes()], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = PONTE_DOWNLOAD_NOME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoga depois do clique para o navegador concluir o download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
