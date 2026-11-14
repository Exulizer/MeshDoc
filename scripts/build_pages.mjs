// Generates the static pages en/index.html, split/index.html and en/split/index.html from index.html + the dictionaries in i18n.js.
// Run: node scripts/build_pages.mjs [--noindex-split]   (re-run after changing index.html or the texts)
// MASTER = scripts/index.master.html (edit THAT file). index.html (German repair page) is generated from it as well; each page only
// contains the text of its own mode (repair or split), so the page text stays short and varied for search engines.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { translations } = await import(pathToFileURL(path.join(root, 'assets/js/i18n.js')).href);
const NOINDEX_SPLIT = process.argv.includes('--noindex-split');
const SRC = fs.readFileSync(path.join(root, 'scripts/index.master.html'), 'utf8');
const esc = (t) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const BASE = 'https://www.meshdoc.de';
const urlOf = (lang, mode) => BASE + (lang === 'en' ? '/en' : '') + (mode === 'split' ? '/split/' : '/');
const plain = (t) => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

// Moves every element marked data-mode-only="<other mode>" into an inert <template data-mode-tpl> (tag-balanced), so the page text only
// contains its own mode. app.js puts the elements back when the visitor switches the mode (model stays loaded).
function stripOtherMode(html, mode) {
  const other = mode === 'split' ? 'repair' : 'split';
  const re = new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)\\b[^>]*\\sdata-mode-only="${other}"[^>]*>`, 'g');
  let out = '', last = 0, m;
  while ((m = re.exec(html))) {
    const tag = m[1];
    if (m.index < last) continue;
    const tre = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
    tre.lastIndex = m.index + m[0].length;
    let depth = 1, t, end = -1;
    while ((t = tre.exec(html))) { if (t[1]) { if (--depth === 0) { end = t.index + t[0].length; break; } } else depth++; }
    if (end < 0) continue;
    out += html.slice(last, m.index) + '<template data-mode-tpl>' + html.slice(m.index, end) + '</template>'; last = end; re.lastIndex = end;
  }
  return out + html.slice(last);
}

function build(lang, mode) {
  const dict = translations[lang];
  const split = mode === 'split';
  let html = SRC;
  if (!split) html = stripOtherMode(html, mode); // split pages keep the repair UI (the code reads it)

  // ---- 1. English: innerHTML for [data-i18n] (tag-balanced) + attributes + a few literals ----------------------------
  if (lang === 'en') {
    const re = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)\sdata-i18n="([^"]+)"([^>]*)>/g;
    let out = '', last = 0, m;
    while ((m = re.exec(html))) {
      const [full, tag, , key] = m;
      if (VOID.has(tag.toLowerCase()) || !dict[key]) continue;
      const start = m.index + full.length;
      const tre = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
      tre.lastIndex = start;
      let depth = 1, t, end = -1;
      while ((t = tre.exec(html))) {
        if (t[1]) { if (--depth === 0) { end = t.index; break; } } else depth++;
      }
      if (end < 0) continue;
      out += html.slice(last, start) + dict[key];
      last = end; re.lastIndex = end;
    }
    html = out + html.slice(last);

    const attr = (dataAttr, target) => {
      html = html.replace(new RegExp(`<[a-zA-Z][^>]*\\s${dataAttr}="([^"]+)"[^>]*>`, 'g'), (tagStr, key) => {
        if (!dict[key]) return tagStr;
        const val = esc(dict[key]);
        return new RegExp(`\\s${target}="`).test(tagStr)
          ? tagStr.replace(new RegExp(`(\\s${target}=")[^"]*"`), `$1${val}"`)
          : tagStr.replace(/\s*\/?>$/, (e) => ` ${target}="${val}"${e}`);
      });
    };
    attr('data-i18n-placeholder', 'placeholder');
    attr('data-i18n-aria', 'aria-label');
    attr('data-i18n-title', 'title');
    attr('data-i18n-alt', 'alt');

    html = html.replace('<html lang="de" data-page-lang="de"', '<html lang="en" data-page-lang="en"');
    html = html.replace('class="lang-btn active" data-lang="de"', 'class="lang-btn" data-lang="de"')
      .replace('class="lang-btn" data-lang="en"', 'class="lang-btn active" data-lang="en"');
    // language-specific link targets and images
    html = html.replace(/href="[^"]*"([^>]*?)data-href-en="([^"]+)"/g, 'href="$2"$1data-href-en="$2"');
    html = html.replace(/(<img\s[^>]*?)src="[^"]*"([^>]*?)data-src-en="([^"]+)"/g, '$1src="$3"$2data-src-en="$3"');
    const lit = [
      ['title="MeshDoc Startseite" aria-label="MeshDoc Startseite"', 'title="MeshDoc home" aria-label="MeshDoc home"'],
      ['id="viewerLoadingTitle">Datei wird geladen …<', `id="viewerLoadingTitle">${dict.loadingTitle}<`],
      ['aria-label="3D-Datei ablegen oder auswählen"', 'aria-label="Drop or select a 3D file"'],
      ['id="segHoleMode" aria-label="Löcher füllen"', 'id="segHoleMode" aria-label="Fill holes"'],
      ['id="segNozzle" aria-label="Düse (mm)"', 'id="segNozzle" aria-label="Nozzle (mm)"'],
      ['aria-label="Datenschutzerklärung Zustimmung"', 'aria-label="Privacy policy consent"'],
      ['aria-label="Hinweis schließen"', 'aria-label="Close notice"'],
    ];
    for (const [a, b] of lit) { if (!html.includes(a)) console.warn('missing literal:', a); html = html.replace(a, b); }
  }

  // ---- 2. mode state ----------------------------------------------------------------------------------------------
  if (split) {
    html = html.replace('data-page-mode="repair"', 'data-page-mode="split"');
    html = html.replace('class="mode-tab active" id="modeTabRepair"', 'class="mode-tab" id="modeTabRepair"')
      .replace(' data-mode="repair" aria-current="page">', ' data-mode="repair">');
    html = html.replace('class="mode-tab" id="modeTabSplit"', 'class="mode-tab active" id="modeTabSplit"')
      .replace('data-mode="split"><span data-i18n="modeTabSplit"', 'data-mode="split" aria-current="page"><span data-i18n="modeTabSplit"');
  }

  // ---- 3. head metadata ------------------------------------------------------------------------------------------
  const title = split ? dict.splitPageTitle : dict.pageTitle;
  const ogTitle = split ? dict.splitPageTitle : dict.ogTitle;
  const desc = split ? dict.splitMetaDescription : dict.metaDescription;
  const setMeta = (sel, val) => { html = html.replace(new RegExp(`(<meta ${sel} content=")[^"]*`), `$1${esc(val)}`); };
  html = html.replace(/<title>.*?<\/title>/, `<title>${title.replace(/&/g, '&amp;')}</title>`);
  setMeta('name="title"', title);
  setMeta('property="og:title"', ogTitle); setMeta('property="twitter:title"', ogTitle);
  setMeta('name="description"', desc);
  setMeta('property="og:description"', desc); setMeta('property="twitter:description"', desc);
  const self = urlOf(lang, mode);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${self}">`);
  setMeta('property="og:url"', self); setMeta('property="twitter:url"', self);
  html = html.replace(/(<link rel="alternate" hreflang="de" href=")[^"]*/, `$1${urlOf('de', mode)}`)
    .replace(/(<link rel="alternate" hreflang="en" href=")[^"]*/, `$1${urlOf('en', mode)}`)
    .replace(/(<link rel="alternate" hreflang="x-default" href=")[^"]*/, `$1${urlOf('de', mode)}`);
  if (lang === 'en') {
    html = html.replace('content="de_DE"', 'content="en_US"').replace('<meta property="og:locale:alternate" content="en_US">', '<meta property="og:locale:alternate" content="de_DE">');
    html = html.replace(/(og:image:alt" content=")[^"]*/, `$1${esc('MeshDoc – free online STL repair and 3D model check before slicing')}`);
  }
  if (split && NOINDEX_SPLIT) html = html.replace(/<meta name="robots" content="[^"]*">/, '<meta name="robots" content="noindex, nofollow">');

  // ---- 4. root-absolute assets (the page lives in a sub-directory) ------------------------------------------------
  if (lang === 'en') html = html.replace('assets/js/i18n-de.js?v=', 'assets/js/i18n-en.js?v=');
  if (lang === 'en' || split) {
    html = html.replace(/(\s(?:href|src))="(assets\/[^"]*)"/g, '$1="/$2"');
    html = html.replace(/"\.\/assets\//g, '"/assets/');
    html = html.replace(/url\('assets\//g, "url('/assets/");
  }

  // ---- 5. structured data ----------------------------------------------------------------------------------------
  const ldMatch = html.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/);
  const ld = JSON.parse(ldMatch[1]);
  const prefix = urlOf(lang, mode);
  if (split) {
    const faq = [1, 2, 3, 4, 5].map((i) => ({ '@type': 'Question', name: dict[`splFaqQ${i}`], acceptedAnswer: { '@type': 'Answer', text: plain(dict[`splFaqA${i}`]) } }));
    const steps = [1, 2, 3, 4].map((i) => ({ '@type': 'HowToStep', name: plain(dict[`splStep${i}T`]), text: plain(dict[`splStep${i}D`]), url: prefix + '#split-how-h' }));
    const de = lang === 'de';
    ld['@graph'] = [
      { '@type': 'WebSite', '@id': prefix + '#website', url: prefix, name: 'MeshDoc', inLanguage: lang },
      {
        '@type': 'WebApplication', '@id': prefix + '#app', name: dict.splitAppTitle, url: prefix, inLanguage: lang,
        applicationCategory: 'DesignApplication', operatingSystem: 'Any (browser)', browserRequirements: 'WebGL, WebAssembly',
        description: plain(dict.splitMetaDescription), isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
        featureList: de
          ? ['Zero-Upload: alles läuft lokal im Browser', 'Schnittvorschläge an Absätzen und Engstellen', 'Schnittebene mit Live-Vorschau der beiden Hälften', 'Dübel-Löcher mit einstellbarem Spiel', 'Teile mit Schnittfläche nach unten als STL-ZIP', 'Early Alpha, ab Tablet-Breite']
          : ['Zero-upload: everything runs locally in the browser', 'Cut suggestions at steps and necks', 'Cut plane with live preview of both halves', 'Dowel sockets with adjustable clearance', 'Parts oriented cut-face down, exported as STL ZIP', 'Early alpha, tablet width and up'],
      },
      { '@type': 'HowTo', '@id': prefix + '#howto', name: dict.splInfoHowH, description: plain(dict.splInfoHowP), step: steps },
      { '@type': 'FAQPage', '@id': prefix + '#faq', mainEntity: faq },
      {
        '@type': 'BreadcrumbList', '@id': prefix + '#breadcrumb', itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'MeshDoc', item: urlOf(lang, 'repair') },
          { '@type': 'ListItem', position: 2, name: dict.splitAppTitle, item: prefix },
        ],
      },
    ];
  } else if (lang === 'en') {
    const g = Object.fromEntries(ld['@graph'].map((n) => [Array.isArray(n['@type']) ? n['@type'][0] : n['@type'], n]));
    g.WebSite.description = 'Quality control for 3D models before slicing – check and repair STL, 3MF & OBJ files.';
    g.WebSite.inLanguage = 'en'; g.WebSite.url = prefix;
    g.SoftwareApplication.url = prefix; g.SoftwareApplication.inLanguage = 'en';
    g.SoftwareApplication.description = 'MeshDoc is a 100% local quality check between your 3D model and the slicer. It analyses and repairs STL, 3MF and OBJ files directly in the browser: it closes open holes, fixes non-manifold edges and inverted normals, checks wall thickness and self-intersections, and exports clean files – without any upload.';
    g.SoftwareApplication.featureList = [
      '100% zero-upload: all geometry processing happens locally in your browser',
      'Detection and automatic closing of open edges and holes (smooth hole fill)',
      'Fixes non-manifold edges and T-junctions',
      'Aligns normals outwards using signed volume',
      'Removes degenerate zero-area and duplicate triangles',
      'Wall-thickness and self-intersection checks',
      'Overhang analysis with traffic-light heat map',
      'Volume-preserving Taubin smoothing',
      'Part positioning: move, rotate, drop to bed, arrange',
      'Unit detection and scaling (inch to mm)',
      'Export as binary STL, ASCII STL, OBJ and 3MF',
    ];
    g.HowTo.name = 'How to check and repair 3D models and STL files for 3D printing';
    g.HowTo.description = 'Step-by-step guide to fixing non-manifold edges, open holes and inverted normals locally with MeshDoc.';
    const steps = [
      ['Drop your 3D file', 'Drag your STL, OBJ or 3MF file into the browser. It is loaded 100% locally, without any server upload.', '#upload-section'],
      ['Review the automatic diagnosis', 'MeshDoc checks topology in real time for open edges, non-manifold spots, inverted normals, overhangs and scale problems.', '#diagnostics-section'],
      ['Run the one-click auto-repair', 'Click the repair button to close gaps watertight, align normals and weld T-junctions.', '#tools-section'],
      ['Download the slicer-ready file', 'Export the verified watertight model as binary STL, 3MF or OBJ for Bambu Studio, OrcaSlicer, PrusaSlicer or Cura.', '#tools-section'],
    ];
    g.HowTo.step = steps.map(([name, text, h]) => ({ '@type': 'HowToStep', name, text, url: prefix + h }));
    g.FAQPage.mainEntity = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
      '@type': 'Question', name: dict[`faqQ${i}`],
      acceptedAnswer: { '@type': 'Answer', text: dict[`faqA${i}`].replace(/<[^>]+>/g, '') },
    }));
    for (const n of ld['@graph']) if (n['@id']) n['@id'] = n['@id'].replace('https://www.meshdoc.de/#', 'https://www.meshdoc.de/en/#');
  }
  html = html.replace(ldMatch[0], `<script type="application/ld+json">\n  ${JSON.stringify(ld, null, 2).replace(/\n/g, '\n  ')}\n  </script>`);
  // Split pages carry one <h1> only ("MeshDoc Teilen"); the repair <h1> waits in an inert template until the visitor switches to Reparatur (toolbar.js)
  if (split) html = html.replace(/<h1\b[^>]*data-mode-only="repair"[^>]*>[\s\S]*?<\/h1>/, (h) => `<template data-h1-tpl>${h}</template>`);
  return html;
}

const targets = [['de', 'repair', 'index.html'], ['en', 'repair', 'en/index.html'], ['de', 'split', 'split/index.html'], ['en', 'split', 'en/split/index.html']];
for (const [lang, mode, file] of targets) {
  const html = build(lang, mode);
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), html, 'utf8');
  const im = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1];
  console.log(`${file} written. importmap CSP hash: sha256-` + crypto.createHash('sha256').update(im, 'utf8').digest('base64'));
}
