/// <reference types="vitest" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * BUILD_ID = hash do conteúdo do bundle gerado. Deploy com código novo
 * gera build novo sozinho (detecção automática de atualização); rebuild
 * sem mudança gera o MESMO id, então não mostra botão à toa. O define
 * injeta um placeholder que este plugin troca pelo hash no fim do build
 * (o placeholder é neutralizado antes de hashear, sem autorreferência).
 */
const BUILD_ID_PLACEHOLDER = '__GO_BUILD_ID__';
function buildIdPlugin(): Plugin {
  return {
    name: 'go-build-id',
    generateBundle(_options, bundle) {
      const hash = createHash('sha256');
      for (const fileName of Object.keys(bundle).sort()) {
        const item = bundle[fileName];
        const content = item.type === 'chunk' ? item.code : String(item.source);
        hash.update(fileName);
        hash.update(content.split(BUILD_ID_PLACEHOLDER).join(''));
      }
      const buildId = hash.digest('hex').slice(0, 16);
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') item.code = item.code.split(BUILD_ID_PLACEHOLDER).join(buildId);
      }
    },
  };
}

// Versão do app embutida no build (src/lib/version.ts), sempre a do package.json.
const appVersion = JSON.parse(readFileSync(path.resolve(__dirname, './package.json'), 'utf8')).version as string;

export default defineConfig({
  plugins: [react(), buildIdPlugin()],
  define: { __APP_VERSION__: JSON.stringify(appVersion), __BUILD_ID__: JSON.stringify(BUILD_ID_PLACEHOLDER) },
  // Worker do MapLibre é carregado como módulo (type: 'module').
  worker: { format: 'es' },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './supabase/functions/_shared'),
    },
  },
  build: {
    target: 'es2020',
    rollupOptions: {
      output: {
        // Só react fixo: motion/charts/pdf como manualChunks eram
        // modulepreload na entrada (baixados em toda abertura, mesmo
        // sem usar). Sem eles, o Rollup separa por rota sob demanda.
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'supabase/functions/_shared/**/*.test.ts'],
  },
});
