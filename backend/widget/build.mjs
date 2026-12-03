// Builds the widget into backend/public:
//   public/widget.js                 tiny loader (short cache)
//   public/widget/panel.<hash>.js    chat panel, content-hashed so it can be cached for a year
// The loader embeds the panel's filename, so shipping a new panel is just a new loader + a new hashed file.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public');
const outWidget = join(out, 'widget');
mkdirSync(outWidget, { recursive: true });

const common = { bundle: true, minify: true, format: 'iife', target: 'es2019', legalComments: 'none', write: false, logLevel: 'warning' };

const panel = await build({ ...common, entryPoints: [join(here, 'panel.ts')] });
const panelCode = panel.outputFiles[0].text;
const hash = createHash('sha256').update(panelCode).digest('hex').slice(0, 10);
const panelFile = `panel.${hash}.js`;

for (const f of readdirSync(outWidget)) if (f.startsWith('panel.') && f !== panelFile) rmSync(join(outWidget, f));
writeFileSync(join(outWidget, panelFile), panelCode);

const loader = await build({
  ...common,
  entryPoints: [join(here, 'loader.ts')],
  define: { __PANEL_FILE__: JSON.stringify(panelFile) },
});
writeFileSync(join(out, 'widget.js'), loader.outputFiles[0].text);

// A page for trying the widget locally (served only outside production).
for (const f of ['demo.html', 'demo.js']) copyFileSync(join(here, f), join(out, f));

const kb = (s) => `${(Buffer.byteLength(s) / 1024).toFixed(1)} KB (${(gzipSync(s).length / 1024).toFixed(1)} KB gzip)`;
console.log(`widget.js        ${kb(loader.outputFiles[0].text)}   <- loaded on every page view`);
console.log(`widget/${panelFile}  ${kb(panelCode)}   <- loaded on first interaction`);
