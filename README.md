# MeshDoc

[![Version](https://img.shields.io/badge/version-2.4.0-blue.svg?style=flat-square)](https://github.com/Exulizer/MeshDoc)
[![License](https://img.shields.io/badge/License-Source--Available-yellow.svg?style=flat-square)](LICENSE)
[![Zero-Upload](https://img.shields.io/badge/Privacy-Zero--Upload-green.svg?style=flat-square)](https://www.meshdoc.de/)

<p align="center">
  <img src="og-image.jpg" alt="MeshDoc: check and repair 3D meshes" width="100%" />
</p>

Check, repair and prepare 3D meshes for printing in your browser. Everything runs locally. Your files never leave your computer.

Live tool: [meshdoc.de](https://www.meshdoc.de/) (German) | [meshdoc.de/en](https://www.meshdoc.de/en/) (English)

## What MeshDoc does

- **Check:** open edges, non-manifold edges, degenerate triangles, flipped normals, volume, surface area, overhangs, wall thickness, self-intersection.
- **Repair:** close holes, orient normals, weld vertices, fix self-intersections locally.
- **Edit:** select, move, delete or merge parts. Scale (including mm to inch), size correction, hollow, thicken walls, drill, smooth, decimate, mirror, auto orient.
- **Measure:** lengths along edges and contours, radii, diameters, inner sizes in the layer view.
- **Split (beta):** cut large models to fit a small print bed. Planes at any angle, suggestions or hand placed. Straight cuts snap onto the nearest wall face, so the printed parts have no step at the seam. Joints: corner joint, dowels, heat inserts, pegs and holes, lap joint, tongue and groove, snap, dovetail.
- **Filament estimate:** weight in grams and length in meters for PLA, PETG, ABS, TPU, PC and nylon, with adjustable infill.
- **Export:** binary STL, ASCII STL, 3MF, OBJ. A PDF change report lists every editing step.

The export always contains the current edited state. Previews, overlays and sliders never change it.

## Privacy

- No upload. All processing runs in the browser.
- No third party servers, no CDNs, no Google Fonts. All libraries are self hosted in `assets/vendor/`.
- The only backend is `contact.php` for the contact form. It has a honeypot against spam and a limit per IP (1 request per 10 seconds, 5 per hour).

## Tech

- Plain JavaScript with native ES modules. No build step for the app itself.
- [Three.js](https://threejs.org/) for the viewport, [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) for ray queries, [Manifold](https://github.com/elalish/manifold) (WebAssembly) for boolean operations, JSZip for 3MF.
- Bilingual (German and English) through `assets/js/i18n-de.js` and `assets/js/i18n-en.js`.
- Served by Apache. The `.htaccess` file sets security headers, MIME types and caching.

## Layout

| Path | Content |
|---|---|
| `index.html`, `en/`, `split/`, `en/split/` | The four pages (repair and split, German and English) |
| `assets/js/` | App modules, tools and workers |
| `assets/css/` | Styles |
| `assets/vendor/` | Self hosted libraries |
| `wissen/`, `anleitungen/` | Guides and how-tos |
| `scripts/` | Build and check scripts |
| `tests/` | Engine tests and smoke test |
| `version.txt` | Build number |

## Run locally

```bash
python3 serve_local.py   # http://127.0.0.1:8080/
```

More notes are in `LOKAL-TESTEN.md` (German).

After changing pages or texts:

```bash
node scripts/build_pages.mjs      # generates en/, split/ and en/split/ pages
python3 scripts/check_build.py    # checks version tokens and build number
python3 tests/smoke.py            # smoke test (needs a server on port 8080)
```

## Updating the repo with a ZIP

Changes arrive as a ZIP with the changed files and their folder structure.

1. Upload the ZIP to the `incoming/` folder in the browser and commit.
2. The GitHub Action `ZIP entpacken` (`.github/workflows/unzip.yml`) unpacks it to the right places, commits as `zip-bot` and deletes the ZIP.
3. Several ZIPs are unpacked one after another, sorted by name. Files with the same name are overwritten. Nothing is deleted.

The current state is in `version.txt`. The action checks the paths and never writes to `.git`, `.github` or `incoming`.

## Deployment

The site runs on Hetzner web hosting with Apache. The repo is the source, the server is filled separately:

1. Upload all files by SFTP (konsoleH or VPS) into the document root of the domain, for example `public_html/`.
2. Upload `.htaccess` too. It sets security headers, the CSP (with `wasm-unsafe-eval` for Manifold), MIME types, caching and the redirect to `https://www.meshdoc.de/`.
3. `contact.php` works without further setup.

The action in this repo only updates GitHub, not the server.

## License

MeshDoc is source available, but not free software. You may use it for personal and commercial work to inspect and repair models. Copying, republishing and redistribution are not allowed. The text in [LICENSE](LICENSE) is binding.

Copyright (c) 2026 Sven Harzer, [svender3d.de](https://www.svender3d.de)
