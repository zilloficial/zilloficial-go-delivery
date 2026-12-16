import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { baixarInstaladorPonte, PONTE_DOWNLOAD_NOME, ponteInstaladorBytes } from './ponteDownload';

/** Lê as entradas de um zip "stored" (sem compressão), como o gerado. */
function zipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = new Map<string, Uint8Array>();
  let off = 0;
  while (off + 30 <= bytes.length && view.getUint32(off, true) === 0x04034b50) {
    const method = view.getUint16(off + 8, true);
    const size = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(off + 30, off + 30 + nameLen));
    const start = off + 30 + nameLen + extraLen;
    expect(method).toBe(0);
    entries.set(name, bytes.subarray(start, start + size));
    off = start + size;
  }
  return entries;
}

describe('download do instalador da ponte', () => {
  it('nome do arquivo e zip íntegro, idêntico aos fontes versionados', () => {
    expect(PONTE_DOWNLOAD_NOME).toBe('go-ponte-instalador.zip');
    const bytes = ponteInstaladorBytes();
    expect([...bytes.subarray(0, 2)]).toEqual([0x50, 0x4b]); // "PK"

    const entries = zipEntries(bytes);
    const srcDir = path.resolve(__dirname, '../../integracao/ponte');
    const fontes = readdirSync(srcDir).sort();
    expect([...entries.keys()].sort()).toEqual(fontes.map((f) => `instalador/${f}`));
    for (const nome of fontes) {
      const esperado = readFileSync(path.join(srcDir, nome));
      expect(Buffer.from(entries.get(`instalador/${nome}`)!).equals(esperado)).toBe(true);
    }
    // O que a loja clica precisa estar dentro do pacote.
    expect(entries.has('instalador/instalar.bat')).toBe(true);
    expect(entries.has('instalador/ponte.py')).toBe(true);
  });

  it('baixar dispara o download do zip com o nome certo', () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:ponte');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const append = vi.spyOn(document.body, 'appendChild');

    baixarInstaladorPonte();

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/zip');
    expect(blob.size).toBe(ponteInstaladorBytes().length);
    const anchor = append.mock.calls[0][0] as HTMLAnchorElement;
    expect(anchor.download).toBe('go-ponte-instalador.zip');
    expect(click).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
