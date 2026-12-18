import { describe, expect, it } from 'vitest';
import { clampPanelHeight, nextPanelSnapOnTap, snapPanel } from './panelDrag';

const heights = { min: 180, mid: 370, full: 574 }; // 390×844 aprox.

describe('snapPanel', () => {
  it('soltando devagar encaixa no ponto mais próximo', () => {
    expect(snapPanel(200, 0, heights)).toBe('min');
    expect(snapPanel(350, 0.1, heights)).toBe('mid');
    expect(snapPanel(520, -0.1, heights)).toBe('full');
  });

  it('flick para cima sobe para o próximo encaixe mesmo soltando baixo', () => {
    expect(snapPanel(210, -0.8, heights)).toBe('mid');
    expect(snapPanel(400, -0.8, heights)).toBe('full');
    expect(snapPanel(574, -0.8, heights)).toBe('full');
  });

  it('flick para baixo desce para o próximo encaixe mesmo soltando alto', () => {
    expect(snapPanel(540, 0.8, heights)).toBe('mid');
    expect(snapPanel(340, 0.8, heights)).toBe('min');
    expect(snapPanel(180, 0.8, heights)).toBe('min');
  });
});

describe('clampPanelHeight', () => {
  it('não passa do expandido nem abaixo do minimizado', () => {
    expect(clampPanelHeight(900, heights)).toBe(574);
    expect(clampPanelHeight(40, heights)).toBe(180);
    expect(clampPanelHeight(400, heights)).toBe(400);
  });
});

describe('nextPanelSnapOnTap', () => {
  it('clique alterna expandir/minimizar', () => {
    expect(nextPanelSnapOnTap('full')).toBe('min');
    expect(nextPanelSnapOnTap('min')).toBe('full');
    expect(nextPanelSnapOnTap('mid')).toBe('full');
  });
});
