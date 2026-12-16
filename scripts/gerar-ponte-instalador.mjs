// Gera src/assets/ponte-instalador.ts (zip em base64) a partir dos
// arquivos-fonte versionados em integracao/ponte/.
//
// Por que base64: o push de arquivos do repositório rejeita binário, então
// o .zip viaja embutido como módulo de texto (mesmo padrão dos outros
// assets) e o navegador monta o download via Blob. Zip "stored" (sem
// compressão) e data fixa: geração determinística, e o teste confere que
// cada arquivo dentro do zip é idêntico ao fonte versionado.
//
// Uso: node scripts/gerar-ponte-instalador.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'integracao', 'ponte');
const outFile = path.join(root, 'src', 'assets', 'ponte-instalador.ts');

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Data DOS fixa (2026-12-16 00:00) para o zip sair sempre igual.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 16;

const files = readdirSync(srcDir).sort();
const chunks = [];
const central = [];
let offset = 0;

for (const name of files) {
  const data = readFileSync(path.join(srcDir, name));
  const entryName = Buffer.from(`instalador/${name}`, 'utf8');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); // assinatura local
  local.writeUInt16LE(20, 4); // versão mínima
  local.writeUInt16LE(0x0800, 6); // nomes em UTF-8
  local.writeUInt16LE(0, 8); // método: stored
  local.writeUInt16LE(DOS_TIME, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(entryName.length, 26);
  local.writeUInt16LE(0, 28);
  chunks.push(local, entryName, data);

  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0); // assinatura do diretório central
  dir.writeUInt16LE(20, 4);
  dir.writeUInt16LE(20, 6);
  dir.writeUInt16LE(0x0800, 8);
  dir.writeUInt16LE(0, 10);
  dir.writeUInt16LE(DOS_TIME, 12);
  dir.writeUInt16LE(DOS_DATE, 14);
  dir.writeUInt32LE(crc, 16);
  dir.writeUInt32LE(data.length, 20);
  dir.writeUInt32LE(data.length, 24);
  dir.writeUInt16LE(entryName.length, 28);
  dir.writeUInt32LE(offset, 42);
  central.push(dir, entryName);
  offset += local.length + entryName.length + data.length;
}

const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);

const zip = Buffer.concat([...chunks, centralBuf, end]);
const base64 = zip.toString('base64');
const lines = base64.match(/.{1,100}/g).map((l) => `  '${l}'`).join(' +\n');

writeFileSync(outFile, `// Instalador da ponte MySQL -> GO Delivery (zip de ${zip.length} bytes em base64).
// Gerado por scripts/gerar-ponte-instalador.mjs a partir de integracao/ponte/.
// Não edite na mão: altere os arquivos-fonte e rode o script de novo.
export const PONTE_INSTALADOR_NOME = 'go-ponte-instalador.zip';
export const PONTE_INSTALADOR_BASE64 =
${lines};
`);
console.log(`OK: ${outFile} (${zip.length} bytes de zip, ${files.length} arquivos)`);
