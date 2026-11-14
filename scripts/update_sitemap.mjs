import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const sitemapPath = path.join(projectRoot, 'sitemap.xml');

if (fs.existsSync(sitemapPath)) {
  const today = new Date().toISOString().split('T')[0];
  let xml = fs.readFileSync(sitemapPath, 'utf8');
  xml = xml.replace(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g, `<lastmod>${today}</lastmod>`);
  fs.writeFileSync(sitemapPath, xml, 'utf8');
  console.log(`[SEO] sitemap.xml lastmod updated to ${today}`);
} else {
  console.error(`[SEO] sitemap.xml not found at ${sitemapPath}`);
}
