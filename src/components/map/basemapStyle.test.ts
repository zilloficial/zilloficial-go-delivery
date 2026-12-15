import { describe, expect, it } from 'vitest';
import { OSM_RASTER_STYLE, resolveMapStyle } from './basemapStyle';

describe('basemapStyle', () => {
  it('sem configuração usa raster OSM (ruas desenhadas sem worker vetorial)', () => {
    expect(resolveMapStyle(undefined)).toBe(OSM_RASTER_STYLE);
    expect(resolveMapStyle('')).toBe(OSM_RASTER_STYLE);
    expect(resolveMapStyle('  ')).toBe(OSM_RASTER_STYLE);
  });

  it('style raster aponta para tiles OSM com atribuição', () => {
    const source = OSM_RASTER_STYLE.sources.osm;
    expect(source.type).toBe('raster');
    if (source.type === 'raster') {
      expect(source.tiles?.[0]).toContain('tile.openstreetmap.org/{z}/{x}/{y}.png');
      expect(source.attribution).toContain('OpenStreetMap');
    }
    expect(OSM_RASTER_STYLE.layers).toEqual([{ id: 'osm', type: 'raster', source: 'osm' }]);
  });

  it('URL configurada é respeitada', () => {
    expect(resolveMapStyle('https://exemplo.test/style.json')).toBe('https://exemplo.test/style.json');
  });
});
