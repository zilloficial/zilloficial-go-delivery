import { describe, expect, it } from 'vitest';
import { decodePolyline, haversine, resolveLocateTarget } from './geo';

describe('geo', () => {
  it('decodifica polyline do Google', () => {
    const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(pts).toHaveLength(3);
    expect(pts[0].lat).toBeCloseTo(38.5, 5);
    expect(pts[0].lng).toBeCloseTo(-120.2, 5);
    expect(pts[2].lng).toBeCloseTo(-126.453, 3);
  });
  it('calcula distância aproximada', () => {
    expect(haversine({ lat: -12.545, lng: -55.711 }, { lat: -12.5495, lng: -55.711 })).toBeGreaterThan(450);
  });
});

describe('botão minha localização', () => {
  const pos = (lat: number, lng: number) => ({ coords: { latitude: lat, longitude: lng } }) as GeolocationPosition;

  it('com posição conhecida centraliza nela sem pedir GPS de novo', async () => {
    let asked = false;
    const target = await resolveLocateTarget({ lat: -12.545, lng: -55.711 }, async () => { asked = true; return pos(0, 0); });
    expect(target).toEqual({ lat: -12.545, lng: -55.711 });
    expect(asked).toBe(false);
  });

  it('sem posição conhecida pede o GPS e centraliza no retorno', async () => {
    const target = await resolveLocateTarget(null, async () => pos(-12.55, -55.72));
    expect(target).toEqual({ lat: -12.55, lng: -55.72 });
  });

  it('GPS negado/indisponível lança a mensagem para a tela avisar', async () => {
    await expect(resolveLocateTarget(null, async () => {
      throw new Error('Permissão de localização negada. Libere nas configurações do navegador.');
    })).rejects.toThrow('Permissão de localização negada');
  });
});
