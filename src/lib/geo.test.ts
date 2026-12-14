import { describe, expect, it } from 'vitest';
import { decodePolyline, haversine } from './geo';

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
