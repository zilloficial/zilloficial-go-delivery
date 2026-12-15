import type { StyleSpecification } from 'maplibre-gl';

/**
 * Basemap raster do OpenStreetMap.
 *
 * O style vetorial do OpenFreeMap (liberty) montava o mapa mas não desenhava
 * as ruas em produção: só a camada de fundo (bege) e a atribuição apareciam,
 * mesmo com o worker do MapLibre empacotado e os tiles respondendo 200 — os
 * tiles vetoriais dependem do worker processar cada tile, e qualquer falha
 * nesse caminho (worker, extensão, rede) deixa o mapa vazio sem erro visível.
 *
 * Tiles raster são imagens prontas: o navegador desenha direto, sem worker
 * vetorial no caminho. Ruas e rótulos vêm no próprio tile.
 */
export const OSM_RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

/** URL de style configurada vence; sem configuração, usa o raster OSM. */
export function resolveMapStyle(configured?: string): string | StyleSpecification {
  const url = configured?.trim();
  return url ? url : OSM_RASTER_STYLE;
}
