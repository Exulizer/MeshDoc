# MeshDoc 🩺 3D Print Mesh Repair & Analyzer

[![Version](https://img.shields.io/badge/version-2.0.0-blue.svg?style=flat-square)](https://github.com/Exulizer/MeshDoc)
[![License: Custom](https://img.shields.io/badge/License-Source--Available-yellow.svg?style=flat-square)](LICENSE)
[![Zero-Upload](https://img.shields.io/badge/Privacy-100%25%20Zero--Upload-emerald.svg?style=flat-square)](https://www.meshdoc.de/)
[![Theme: Dark%20%2F%20Light](https://img.shields.io/badge/Theme-Dark%20%2F%20Light-blueviolet.svg?style=flat-square)](https://www.meshdoc.de/)
[![WebGL: Three.js](https://img.shields.io/badge/3D-Three.js%20WebGL-black.svg?style=flat-square)](https://threejs.org/)
[![Server: Hetzner](https://img.shields.io/badge/Backend-Hetzner%20PHP%20Mailer-red.svg?style=flat-square)](https://www.hetzner.com/)

<p align="center">
  <img src="og-image.jpg" alt="MeshDoc — 3D Print Mesh Diagnostics & Auto-Repair" width="100%" />
</p>

> **100% Client-Side 3D Mesh Diagnostics & Auto-Repair Engine for Additive Manufacturing & 3D Printing.**
> Automated repair of broken STL, OBJ, and 3MF files directly in browser memory — Zero-Upload, no cloud dependencies, maximum privacy.

🌐 **Website & Live Tool:** [https://www.meshdoc.de/](https://www.meshdoc.de/)

---

## ✨ Features & Capabilities

### ✂️ Split & Join Mode (v2.0, Early Alpha)
* **Cut large models** to fit a small print bed: planes in any angle, automatic suggestions, hand-placed cuts.
* **Exact cuts:** every straight plane snaps onto the nearest wall face (within 0.15 mm), so the printed parts have no step at the seam. Click a face in the 3D view and the cut plane lies exactly on it.
* **Corner joint (new):** fingers or dovetails reach into both walls of a 90° corner, flush with the outer faces and printable without overhangs. Live section view, fit test and an "L corner" sample.
* **More joints:** dowels, heat inserts, pegs and holes, lap joint, tongue and groove, snap, dovetail (Zinkung) with an adjustable relief notch.
* Everything runs in the browser (Manifold WASM), nothing is uploaded.

### 1. 🌓 Dual Dark & Light Mode Theme Engine (v1.6)
* **Zero-FOUC Theme Switcher:** Instant theme initialization before DOM render prevents any blinding white or dark flashes.
* **WCAG AA/AAA Contrast Compliance:** Fully tuned high-contrast Light Mode palette ensuring crystal-clear text readability on all cards, badges, and diagnostic drawers, with Dark Mode as default.
* **Streamlined Header:** Clean, uncluttered top navigation bar with unified controls and centralized language switcher.

### 2. 🎨 Adaptive CAD Studio 3D Viewport (v1.6)
* **Dynamic Three.js Environment:** Seamlessly switches between high-tech dark space and a bright, modern CAD studio background (`#edf2f7`).
* **Adaptive Build Plate & Lighting:** Real-time adaptation of the 220x220 mm build plate grid, boundary frame, directional lighting, and contrast-tuned shaders for original and repaired meshes.

### 3. 🔒 100% Zero-Upload & Maximum Privacy (GDPR)
* All file operations (parsing, diagnostics, ear-clipping hole repair, vertex welding, and export) execute strictly **locally inside client browser memory** (`Float32Array`, `Blob`, `ArrayBuffer`).
* No server uploads, no cloud dependencies, and no third-party CDNs (all fonts and Three.js modules are self-hosted).

### 4. 🚀 Zero-Idle GPU & Demand-Driven WebGL Engine (v1.5)
* **0% Idle GPU Utilization:** WebGL rendering loop pauses completely during stationary states, eliminating GPU fan noise, excessive power draw, and screen flickering.
* **Optimized CAD 3-Point Lighting:** Crystal-clear topological inspection without the heavy VRAM depth-pass overhead of dynamic 2048 shadow maps.

### 5. 📊 Two-Phase Vorher/Nachher Comparison Architecture (v1.5)
* **Pre-Repair Inspection:** Shows exact verified vertex/triangle counts and explains precise repair operations.
* **Post-Repair Audit:** Displays full Before ➔ After comparison with exact delta badges (`±Δ`) and verified 100% Watertight / Manifold status.

### 4. ⚡ Deep Multi-Pass Force-Repair Pipeline
* **Remove Redundant CAD Duplicate Faces:** Identifies and cleans overlapping triangles from complex multi-body CAD exports.
* **Planar Ear-Clipping Hole Triangulation:** Reliable closure of open boundary loops and missing surface patches.
* **Topological BFS Surface Normal Alignment:** Consistent outward-facing normal winding propagation across shared edge graphs.
* **Spatial Vertex Welding:** Merges duplicated co-located vertices using a spatial hash table.
* **Sharp CAD Facet Shading:** Recalculates exact face normals for crystal-clear geometry rendering.

### 5. 🔬 Interactive 3D Viewport & Live Laser Hologram Scanner
* **Live 3D Scanning Laser:** Animated visual scanning HUD during the repair process with real-time multi-step progress feedback.
* **Zero-Offset Defect Lines:** Open edges (Red) and non-manifold edges (Yellow) are rigidly parented to the model for perfect alignment.
* **Comparison Modes:** *Original*, *Repaired*, and *Split-View* (Side-by-side pre/post inspection).
* **Bed Alignment Tools:** 1-click drop to build bed (`Z = 0`) and centering on a 220 x 220 mm build plate.
* **Non-Intrusive Sticky Repair Pill:** Floating quick-action button docked at bottom-center when scrolling past the dashboard.
* **Smooth Ease-In-Out Back-To-Top:** High-precision easing navigation (`easeInOutCubic`).

### 4. 📊 Detailed Diagnostics & Interactive Accordions
* Expandable diagnostic cards explaining the **exact root cause in 3D slicers** and the **applied algorithmic solution**.
* Metrics: Triangle count, vertices, dimensions (X × Y × Z in mm), surface area (cm²), and signed volume (cm³).
* **Slicer-Readiness Assessment:** Evaluated for Bambu Studio, OrcaSlicer, PrusaSlicer, and Ultimaker Cura.

### 5. ⚖️ Filament & Material Estimator
* Automatic calculation of model weight (g) and filament length (m) for **PLA, PETG, ABS, and TPU** with customizable infill (0 – 100%).

### 6. 💾 Multi-Format Export
* **Binary STL:** Compact binary STL for all 3D printing slicers.
* **ASCII STL:** Human-readable STL format.
* **3MF:** Modern 3D Manufacturing Format container packaging.
* **Wavefront OBJ:** Universal 3D polygonal geometry.

### 7. 📬 Hetzner-Server Backend (`contact.php`)
* Secure PHP backend for Hetzner Webhosting & Cloud servers.
* Anti-spam honeypot, header injection protection, rate limiting, and SPF/DMARC compliant delivery to `info@meshdoc.de`.

---

## 🚀 Quick Start & Local Execution

No build step or Node.js environment required!

### With Python:
```bash
# Clone the repository
git clone https://github.com/Exulizer/MeshDoc.git
cd MeshDoc

# Run local HTTP server
python -m http.server 8080
```
Open **[http://localhost:8080](http://localhost:8080)** in your browser.

### With Node.js (npx):
```bash
npx serve .
```

---

## 🌐 Deployment to Hetzner Webhosting

1. Connect via SFTP to your Hetzner Webhosting (konsoleH) or VPS.
2. Upload all files into your domain's public document root (e.g. `public_html/` or `www/`).
3. Done! The web application and the PHP mailer backend (`contact.php`) work instantly out-of-the-box.

---

## 📄 License & Credits

Developed by **Sven Harzer** ([svender3d.de](https://www.svender3d.de))  
Licensed under the **MeshDoc Source-Available End-User License** (Free for personal and commercial usage).