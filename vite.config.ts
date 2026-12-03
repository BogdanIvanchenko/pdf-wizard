import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteStaticCopy } from 'vite-plugin-static-copy';

// pdf.js needs these resource folders at runtime (CJK fonts, standard fonts,
// JPEG2000/JBIG2 decoders, ICC profiles). They are copied to /pdfjs/ in the build.
const pdfjsAssets = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

export default defineConfig({
  // Relative base so the same build works on GitHub Pages (/pdf-wizard/) and at a domain root.
  base: './',
  plugins: [
    react(),
    viteStaticCopy({
      targets: pdfjsAssets.map((dir) => ({
        src: `node_modules/pdfjs-dist/${dir}/*`,
        dest: `pdfjs/${dir}`,
      })),
    }),
  ],
});
