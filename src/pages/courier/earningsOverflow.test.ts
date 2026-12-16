import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Regressão do print do dono (22:55): Ganhos deslocada, faixa branca na
// direita. O gráfico (recharts) em grid sem min-w-0 empurrava a página.
const src = readFileSync(path.join(process.cwd(), 'src/pages/courier/CourierEarnings.tsx'), 'utf8');
const css = readFileSync(path.join(process.cwd(), 'src/index.css'), 'utf8');
const html = readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

describe('Ganhos sem overflow horizontal', () => {
  it('raiz corta overflow-x e grid/gráfico têm min-w-0', () => {
    expect(src).toContain('overflow-x-clip');
    expect(src).toContain('grid min-w-0 gap-4 lg:grid-cols-5');
    expect(src).toContain('h-48 w-full min-w-0');
  });
  it('html/body/#root não rolam para o lado', () => {
    expect(css).toContain('overflow-x: clip');
  });
});

describe('boot sem tela branca', () => {
  it('index.html tem splash e watchdog externo (CSP bloqueia script inline)', () => {
    expect(html).toContain('id="go-boot"');
    expect(html).toContain('<script src="/boot.js"></script>');
    const boot = readFileSync(path.join(process.cwd(), 'public/boot.js'), 'utf8');
    expect(boot).toContain('go:boot-reload-at');
  });
});
