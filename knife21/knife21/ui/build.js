// Bundles src/*.js into the single-file game page.
//   node ui/build.js
// Outputs: dist/knife21-artifact.html (fragment for publishing) and dist/knife21.html (standalone document)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const order = ['rng', 'cards', 'hand', 'config', 'engine', 'bots'];

let bundle = '';
for (const name of order) {
  let src = readFileSync(join(root, 'src', `${name}.js`), 'utf8');
  src = src.replace(/^import .*;$/gm, '').replace(/^export (async )?(function|class|const)/gm, '$1$2');
  if (name === 'config') src += '\nconst DEFAULT_CONFIG = CONFIG;\n';
  bundle += `\n// ---- ${name}.js ----\n${src}\n`;
}

const template = readFileSync(join(root, 'ui', 'template.html'), 'utf8');
const fragment = template.replace('/*ENGINE*/', () => bundle);
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'knife21-artifact.html'), fragment);

const standalone = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body style="margin:0">
${fragment}
</body></html>`;
writeFileSync(join(root, 'dist', 'knife21.html'), standalone);
console.log('built dist/knife21-artifact.html', fragment.length, 'bytes');
