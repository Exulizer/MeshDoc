// Builds the upload folder: node scripts/make_upload.mjs <outDir>
// Copies only the site files and minifies all JS (needs esbuild: `npm i -D esbuild`, or ESBUILD_PATH=/path/to/esbuild).
// Run `node scripts/build_pages.mjs` first (generates the HTML pages from scripts/index.master.html).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || 'upload');
const require = createRequire(import.meta.url);
const esbuild = require(process.env.ESBUILD_PATH || 'esbuild');

const FILES = ['.htaccess', 'assets', 'contact.php', 'datenschutz.html', 'en', 'google101955cdd442759f.html', 'impressum.html', 'index.html',
  'llms.txt', 'og-image.jpg', 'robots.txt', 'site.webmanifest', 'sitemap.xml', 'split', 'wissen', 'LICENSE', 'apple-touch-icon.png',
  'favicon-16x16.png', 'favicon-32x32.png', 'favicon-48x48.png', 'favicon.ico', 'favicon.svg', 'icon-192.png', 'icon-512.png'];

fs.rmSync(out, { recursive: true, force: true });
let before = 0, after = 0, n = 0;
function copy(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); for (const f of fs.readdirSync(src)) copy(path.join(src, f), path.join(dst, f)); return; }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (/\.js$/.test(src) && !/\.min\.js$/.test(src)) {
    const code = fs.readFileSync(src, 'utf8');
    const min = esbuild.transformSync(code, { minify: true, format: 'esm', target: 'es2022', legalComments: 'none' }).code;
    fs.writeFileSync(dst, min); before += code.length; after += min.length; n++;
  } else fs.copyFileSync(src, dst);
}
for (const f of FILES) if (fs.existsSync(path.join(root, f))) copy(path.join(root, f), path.join(out, f));
console.log(`${n} JS files minified: ${(before / 1024).toFixed(0)} KB -> ${(after / 1024).toFixed(0)} KB; output: ${out}`);
