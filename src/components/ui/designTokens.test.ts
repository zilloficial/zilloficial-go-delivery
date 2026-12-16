import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Padrão visual GO (item UX 7): botões/cores/fontes/espaços num padrão só.
// Este teste trava os desvios já corrigidos para não voltarem tela a tela:
// cor fora da identidade, tamanho avulso e placeholder apagado.
const root = process.cwd();
const css = readFileSync(path.join(root, 'src/index.css'), 'utf8');
const tailwind = readFileSync(path.join(root, 'tailwind.config.ts'), 'utf8');

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(full);
    return e.name.endsWith('.tsx') ? [full] : [];
  });
}
const screens = tsxFiles(path.join(root, 'src'))
  .map((f) => ({ f: path.relative(root, f), src: readFileSync(f, 'utf8') }));

describe('tokens do padrão visual', () => {
  it('identidade e contraste definidos no Tailwind', () => {
    expect(tailwind).toContain("orange: '#FF5A00'");
    expect(tailwind).toContain("orangeDeep: '#C2410C'"); // texto laranja pequeno legível
    expect(tailwind).toContain("orangeSoft: '#FFF3E8'"); // fundo laranja clarinho
    expect(tailwind).toContain("muted: '#5F5F5F'"); // secundário AA (antes #777)
    expect(tailwind).toContain('caption:'); // legenda mínima única
  });

  it('classes compartilhadas de botão/chip/card existem', () => {
    for (const cls of ['.btn-primary', '.btn-secondary', '.btn-danger', '.btn-dark', '.chip', '.chip-active', '.card-dark']) {
      expect(css).toContain(cls);
    }
  });

  it('campo nunca herda texto invisível nem placeholder apagado', () => {
    expect(css).toContain('input::placeholder, textarea::placeholder { color: #5f5f5f; opacity: 1; }');
    expect(css).toContain('select, textarea { color: #101010; }');
    expect(css).not.toContain('placeholder:text-brand-muted/');
  });

  it('nenhuma tela volta aos desvios corrigidos', () => {
    const banned = ['bg-orange-50', 'bg-orange-100', 'accent-[#FF5A00]', 'text-[11px]', 'text-[10px]', 'rounded-[2rem]', 'rounded-[1.75rem]'];
    for (const { f, src } of screens) {
      for (const b of banned) expect(src, `${f} usa ${b}`).not.toContain(b);
    }
  });
});
