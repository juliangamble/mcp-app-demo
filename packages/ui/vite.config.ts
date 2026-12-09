import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const MAX_BYTES = 300 * 1024; // TASKS 6.1 budget for the single HTML file

/**
 * After each build (including `vite build --watch`), wraps dist/index.html as an ES module
 * (dist/html.js + html.d.ts) so the runtime-agnostic MCP server can import the panel as a
 * string on Node and on Workers, with no file-system access.
 */
function emitHtmlModule(): Plugin {
  return {
    name: 'cdfg-emit-html-module',
    apply: 'build',
    closeBundle() {
      const htmlPath = new URL('./dist/index.html', import.meta.url);
      const html = readFileSync(htmlPath, 'utf8');
      const bytes = statSync(htmlPath).size;
      writeFileSync(
        new URL('./dist/html.js', import.meta.url),
        `export default ${JSON.stringify(html)};\n`,
      );
      writeFileSync(
        new URL('./dist/html.d.ts', import.meta.url),
        '/** The in-chat panel: one self-contained HTML document. */\n' +
          'declare const html: string;\nexport default html;\n',
      );
      this.info(`dist/index.html ${(bytes / 1024).toFixed(1)} KB -> dist/html.js`);
      if (bytes > MAX_BYTES)
        this.error(`dist/index.html is over the ${MAX_BYTES / 1024} KB budget`);
    },
  };
}

// Builds the in-chat panel as ONE self-contained HTML file (DESIGN §5.1): MCP Apps hosts render
// a single HTML document in a sandboxed iframe, so scripts, styles and the logo are all inlined.
export default defineConfig({
  plugins: [preact(), viteSingleFile(), emitHtmlModule()],
  resolve: {
    // Use the shared package's TypeScript source directly (product facts, later the zod schemas).
    alias: { '@cdfg/shared': fileURLToPath(new URL('../shared/src', import.meta.url)) },
  },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, reportCompressedSize: false },
});
