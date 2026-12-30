// Builds the UI into ../share/openhop/plugins/hoptics.scope/ui (packed into the wheel).
// Third-party code bundled into app.js keeps its licence: every package esbuild pulls in is
// listed, with its full licence text, in THIRD_PARTY_NOTICES.txt (shipped in the wheel) and
// at the top of app.js. The build fails if a bundled package has no licence file.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
const version = JSON.parse(readFileSync(new URL('../openhop-plugin.json', import.meta.url), 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('bad version in openhop-plugin.json');
const out = fileURLToPath(new URL('../share/openhop/plugins/hoptics.scope/ui/', import.meta.url));
const opts = { entryPoints: ['src/main.js'], bundle: true, format: 'esm', target: 'es2020', define: { 'process.env.NODE_ENV': '"production"', __SCOPE_VERSION__: JSON.stringify(version) } };

// 1. which npm packages end up in the bundle
const meta = (await build({ ...opts, write: false, metafile: true })).metafile;
const pkgs = [...new Set(Object.keys(meta.inputs).map((k) => k.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean))].sort();
const notices = pkgs.map((name) => {
  const dir = `node_modules/${name}/`;
  const pj = JSON.parse(readFileSync(dir + 'package.json', 'utf8'));
  const lic = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  if (!lic) throw new Error(`${name} has no licence file; can't ship it`);
  return `${name} ${pj.version} (${pj.license})\n${'-'.repeat(60)}\n${readFileSync(dir + lic, 'utf8').trim()}\n`;
});
const text = `Hoptics Scope ${version} includes the following third-party software in ui/assets/app.js.\n\n${notices.join('\n')}`;

// 2. the real build, with the notices at the top of app.js
rmSync(out, { recursive: true, force: true });
mkdirSync(out + 'assets', { recursive: true });
await build({ ...opts, minify: true, outfile: out + 'assets/app.js', legalComments: 'eof', banner: { js: `/*! ${text.replaceAll('*/', '* /')} */` } });
await build({ entryPoints: ['src/style.css'], bundle: true, minify: true, outfile: out + 'assets/app.css' });
copyFileSync('index.html', out + 'index.html');
copyFileSync('reticle.svg', out + 'assets/reticle.svg');
writeFileSync(out + 'THIRD_PARTY_NOTICES.txt', text);
writeFileSync(new URL('../THIRD_PARTY_NOTICES.txt', import.meta.url), text);   // also in the wheel's .dist-info
console.log('built ->', out, '| bundled:', pkgs.join(', '));
