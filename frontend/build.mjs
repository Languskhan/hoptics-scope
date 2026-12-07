// Builds the UI into ../share/openhop/plugins/hoptics.scope/ui (packed into the wheel).
import { build } from 'esbuild';
import { mkdirSync, copyFileSync, rmSync } from 'node:fs';
const out = new URL('../share/openhop/plugins/hoptics.scope/ui/', import.meta.url).pathname;
rmSync(out, { recursive: true, force: true });
mkdirSync(out + 'assets', { recursive: true });
await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'esm', target: 'es2020', outfile: out + 'assets/app.js', legalComments: 'eof', define: { 'process.env.NODE_ENV': '"production"' } });
await build({ entryPoints: ['src/style.css'], bundle: true, minify: true, outfile: out + 'assets/app.css' });
copyFileSync('index.html', out + 'index.html');
copyFileSync('reticle.svg', out + 'assets/reticle.svg');
console.log('built ->', out);
