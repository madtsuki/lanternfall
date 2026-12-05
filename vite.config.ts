import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
// assets/ is served at the web root (sprites, audio, manifest) so the client loads them by manifest path.
export default defineConfig({ plugins: [tailwindcss()], base: './', publicDir: 'assets', build: { outDir: 'dist', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000 } });
