/// <reference types="vite/client" />

/** Versão do package.json injetada no build (vite.config.ts). */
declare const __APP_VERSION__: string;

/** Hash de conteúdo do build, injetado no fim do build (vite.config.ts). */
declare const __BUILD_ID__: string;

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  readonly VITE_GOOGLE_MAPS_API_KEY?: string;
  readonly VITE_GOOGLE_MAP_ID?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
