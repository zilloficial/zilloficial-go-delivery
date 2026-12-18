import { describe, expect, it } from 'vitest';
import { followCamera, interpolatePosition, shouldAnimateMarker } from './mapFollow';

const courier = { lat: -12.5425, lng: -55.7211 }; // Centro de Sorriso
const nearDest = { lat: -12.549, lng: -55.728 }; // ~1 km
const farDest = { lat: -12.62, lng: -55.82 }; // ~14 km

describe('followCamera — seguir o entregador', () => {
  it('destino perto: enquadra entregador + destino juntos', () => {
    const cam = followCamera(courier, [nearDest], 15);
    expect(cam.mode).toBe('fit');
    if (cam.mode === 'fit') expect(cam.points).toEqual([courier, nearDest]);
  });

  it('destino longe: centra no entregador com zoom de bairro', () => {
    const cam = followCamera(courier, [farDest], 12);
    expect(cam).toEqual({ mode: 'center', center: courier, zoom: 15 });
  });

  it('sem destino: centra no entregador sem afastar o zoom do usuário', () => {
    expect(followCamera(courier, [], 16.5)).toEqual({ mode: 'center', center: courier, zoom: 16.5 });
    expect(followCamera(courier, [], 19)).toEqual({ mode: 'center', center: courier, zoom: 17 });
  });

  it('navegação com rumo centra nele mesmo com destino perto', () => {
    const cam = followCamera(courier, [nearDest], 14, { heading: 90 });
    expect(cam).toEqual({ mode: 'center', center: courier, zoom: 16 });
  });

  it('só inclui no enquadramento os pontos perto dele', () => {
    const cam = followCamera(courier, [nearDest, farDest], 15);
    expect(cam.mode).toBe('fit');
    if (cam.mode === 'fit') expect(cam.points).toEqual([courier, nearDest]);
  });
});

describe('marcador deslizando entre posições do GPS', () => {
  it('interpola do ponto antigo ao novo', () => {
    expect(interpolatePosition({ lat: 0, lng: 0 }, { lat: 2, lng: 4 }, 0.5)).toEqual({ lat: 1, lng: 2 });
    expect(interpolatePosition({ lat: 0, lng: 0 }, { lat: 2, lng: 4 }, 2)).toEqual({ lat: 2, lng: 4 });
  });

  it('anima deslocamento normal, não anima salto nem posição igual', () => {
    expect(shouldAnimateMarker(courier, nearDest)).toBe(true);
    expect(shouldAnimateMarker(courier, farDest)).toBe(false);
    expect(shouldAnimateMarker(courier, courier)).toBe(false);
  });
});
