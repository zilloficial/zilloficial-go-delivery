import { randomUUID } from 'node:crypto';
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const releaseId = randomUUID();
export default defineConfig({
  define: { 'import.meta.env.GO_BUILD': JSON.stringify(releaseId) },
  plugins: [react(), {
    name: 'go-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'go-version.json', source: JSON.stringify({ id: releaseId }) });
    },
  }],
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
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          motion: ['framer-motion'],
          charts: ['recharts'],
          pdf: ['jspdf', 'jspdf-autotable'],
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
