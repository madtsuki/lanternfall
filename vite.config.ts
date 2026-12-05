import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
// two pages: the game (index.html) and the party-mode phone controller (pad.html).
// assets/ is served at the web root (sprites, audio, manifest) so the client loads them by manifest path.
export default defineConfig({ plugins: [tailwindcss()], base: './', publicDir: 'assets', build: { outDir: 'dist', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000, rollupOptions: { input: { main: 'index.html', pad: 'pad.html' } } } });
