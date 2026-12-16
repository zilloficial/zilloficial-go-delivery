/// <reference types="vite/client" />

/** Versão do package.json injetada no build (vite.config.ts). */
declare const __APP_VERSION__: string;

/** Hash de conteúdo do build, injetado no fim do build (vite.config.ts). */
declare const __BUILD_ID__: string;

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  /** URL do OSRM (padrão: servidor público). Aponte para um osrm-backend próprio quando houver. */
  readonly VITE_OSRM_URL?: string;
  /** URL do Nominatim (padrão: servidor público). Aponte para um próprio quando houver. */
  readonly VITE_NOMINATIM_URL?: string;
  /** Estilo do mapa MapLibre (padrão: OpenFreeMap Liberty). */
  readonly VITE_MAP_STYLE_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
