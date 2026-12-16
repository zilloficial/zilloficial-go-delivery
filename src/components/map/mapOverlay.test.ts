import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

// Regressões do dono (2026-12-15): botão de autolocalizar embaixo do
// "© OpenStreetMap" e, na tela do motoboy, por cima do sino de notificações.
describe('sobreposições nos cantos do mapa', () => {
  it('LocationPicker: botão acima da atribuição, toque >= 44px', () => {
    const src = read('src/components/map/LocationPicker.tsx');
    expect(src).toContain('absolute bottom-12 right-3 z-10');
    expect(src).toContain('min-h-[44px]');
    expect(src).not.toContain('absolute bottom-3 right-3');
  });

  it('motoboy: sino e localização empilhados, sem top fixo sem safe-area', () => {
    const src = read('src/pages/courier/CourierHome.tsx');
    expect(src).toContain('flex shrink-0 flex-col items-end gap-3');
    expect(src).not.toContain('top-[calc(var(--go-top-banner,0px)+6rem)]');
    // atribuição visível acima do painel minimizado
    expect(src).toContain('--go-map-attrib-bottom');
  });

  it('atribuição deslocável por tela e botões com toque >= 44px', () => {
    expect(read('src/index.css')).toContain(
      '.maplibregl-map .maplibregl-ctrl-bottom-right { bottom: var(--go-map-attrib-bottom, 0px); }');
    expect(read('src/components/map/MapView.tsx')).toContain('min-h-[44px]');
    expect(read('src/components/layout.tsx')).toContain('min-h-[44px] w-11 min-w-[44px]');
  });
});
