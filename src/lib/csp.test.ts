import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Domínios que o front chama via fetch/XHR: todos precisam estar no
// connect-src da CSP, senão o navegador bloqueia a consulta em produção
// (foi o que quebrou a busca de loja pelo CNPJ na BrasilAPI).
const CONNECT_DOMAINS = [
  'https://godelivery-api.shardweb.app',
  'https://tile.openstreetmap.org',
  'https://router.project-osrm.org',
  'https://nominatim.openstreetmap.org',
  'https://viacep.com.br',
  'https://brasilapi.com.br',
];

function connectSrc(file: string): string {
  const raw = readFileSync(file, 'utf8');
  const csp = raw.match(/"Content-Security-Policy",\s*"value":\s*"([^"]+)"/)?.[1] ?? '';
  return csp.match(/connect-src ([^;]+);/)?.[1] ?? '';
}

describe('CSP connect-src', () => {
  it.each(['public/serve.json', 'vercel.json'])(
    '%s libera todos os domínios chamados pelo front',
    (file) => {
      const src = connectSrc(file);
      expect(src).toContain("'self'");
      for (const domain of CONNECT_DOMAINS) expect(src).toContain(domain);
      expect(src).not.toContain('*');
    },
  );

  it('serve.json e vercel.json têm o mesmo connect-src', () => {
    expect(connectSrc('public/serve.json')).toBe(connectSrc('vercel.json'));
  });
});
