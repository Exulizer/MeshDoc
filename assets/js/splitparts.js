/**
 * splitparts.js – automatic detection of separable parts (chimney, cabin, eyes, handles, horns ...) for ANY mesh.
 * Pure JS, no three.js / wasm. Input: flat position / index arrays (Y-up mm, closed mesh).
 *
 * Method (scale-space morphological opening):
 *   1. voxelize the solid (z-ray parity), ~100 cells along the longest side
 *   2. exact 3D Euclidean distance transform (inside distance)
 *   3. for several ball radii r: opening(r) = union of all balls of radius r that fit inside the solid.
 *      What the opening removes (solid minus opened) are the features narrower than 2r: chimneys, handles, horns, eyes ...
 *   4. connected components of that residue are part candidates. For each one we measure the contact patch to the rest
 *      (the "base"), fit a plane to it (any orientation) and build a bounded cutter: the footprint of the base extruded
 *      along the plane normal. part = model ∩ cutter, rest = model − cutter. A joint (dowel) sits on the flat base.
 *
 * Everything returned is a suggestion with the numbers that justify it; nothing is applied automatically.
 */

import { candidatesFromProfile } from './splitdetect.js?v=2.0.0';

const INF = 1e20;

// ------------------------------------------------------------------------------------------------ voxelization
export function voxelize(pos, idx, N = 100) {
  const nv = pos.length / 3;
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) { const v = pos[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const vs = Math.max(ext[0], ext[1], ext[2]) / N;
  const pad = 3;
  const dim = ext.map((e) => Math.ceil(e / vs) + 2 * pad);
  const origin = lo.map((l) => l - pad * vs);
  const [nx, ny, nz] = dim;
  const solid = new Uint8Array(nx * ny * nz);
  const tris = idx ? idx.length / 3 : nv / 3;
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  // ray columns along z through the cell centres (tiny offset avoids hitting vertices/edges exactly)
  const jx = vs * 0.0137, jy = vs * 0.0071;
  const colCount = new Uint32Array(nx * ny);
  const tri = new Float64Array(9);
  const cellRange = (t) => {
    for (let k = 0; k < 3; k++) { const v = vi(t, k); tri[k * 3] = pos[v * 3]; tri[k * 3 + 1] = pos[v * 3 + 1]; tri[k * 3 + 2] = pos[v * 3 + 2]; }
    const minx = Math.min(tri[0], tri[3], tri[6]), maxx = Math.max(tri[0], tri[3], tri[6]);
    const miny = Math.min(tri[1], tri[4], tri[7]), maxy = Math.max(tri[1], tri[4], tri[7]);
    return [Math.max(0, Math.ceil((minx - origin[0] - jx) / vs - 0.5)), Math.min(nx - 1, Math.floor((maxx - origin[0] - jx) / vs - 0.5)),
      Math.max(0, Math.ceil((miny - origin[1] - jy) / vs - 0.5)), Math.min(ny - 1, Math.floor((maxy - origin[1] - jy) / vs - 0.5))];
  };
  const hit = (cx, cy) => { // z of the ray hit or NaN, uses `tri`
    const x0 = tri[0], y0 = tri[1], x1 = tri[3], y1 = tri[4], x2 = tri[6], y2 = tri[7];
    const d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (d === 0) return NaN;
    const a = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) / d;
    const b = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) / d;
    const c = 1 - a - b;
    if (a < 0 || b < 0 || c < 0) return NaN;
    return a * tri[2] + b * tri[5] + c * tri[8];
  };
  for (let t = 0; t < tris; t++) {
    const [i0, i1, j0, j1] = cellRange(t);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const z = hit(origin[0] + (i + 0.5) * vs + jx, origin[1] + (j + 0.5) * vs + jy);
      if (z === z) colCount[j * nx + i]++;
    }
  }
  const start = new Uint32Array(nx * ny + 1);
  for (let c = 0; c < nx * ny; c++) start[c + 1] = start[c] + colCount[c];
  const zs = new Float32Array(start[nx * ny]);
  const fillPos = start.slice(0, nx * ny);
  for (let t = 0; t < tris; t++) {
    const [i0, i1, j0, j1] = cellRange(t);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const z = hit(origin[0] + (i + 0.5) * vs + jx, origin[1] + (j + 0.5) * vs + jy);
      if (z === z) zs[fillPos[j * nx + i]++] = z;
    }
  }
  let count = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i, a = start[c], b = start[c + 1];
    if (b - a < 2) continue;
    const arr = Array.from(zs.subarray(a, b)).sort((p, q) => p - q);
    for (let k = 0; k + 1 < arr.length; k += 2) {
      const k0 = Math.max(0, Math.ceil((arr[k] - origin[2]) / vs - 0.5)), k1 = Math.min(nz - 1, Math.floor((arr[k + 1] - origin[2]) / vs - 0.5));
      for (let z = k0; z <= k1; z++) { solid[(z * ny + j) * nx + i] = 1; count++; }
    }
  }
  return { nx, ny, nz, vs, origin, solid, count };
}

// ------------------------------------------------------------------------------------------------ distance transform
function edt1d(f, n, out, v, z) {
  let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k]; out[q] = (q - p) * (q - p) + f[p];
  }
}

/** squared distance (in voxel units) of every foreground voxel to the nearest background voxel. */
export function edt3d(fg, nx, ny, nz) {
  const total = nx * ny * nz, g = new Float32Array(total);
  for (let i = 0; i < total; i++) g[i] = fg[i] ? INF : 0;
  const m = Math.max(nx, ny, nz), f = new Float64Array(m), o = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 2);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { // x lines
    const b = (k * ny + j) * nx;
    for (let i = 0; i < nx; i++) f[i] = g[b + i];
    edt1d(f, nx, o, v, z); for (let i = 0; i < nx; i++) g[b + i] = o[i];
  }
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { // y lines
    for (let j = 0; j < ny; j++) f[j] = g[(k * ny + j) * nx + i];
    edt1d(f, ny, o, v, z); for (let j = 0; j < ny; j++) g[(k * ny + j) * nx + i] = o[j];
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { // z lines
    for (let k = 0; k < nz; k++) f[k] = g[(k * ny + j) * nx + i];
    edt1d(f, nz, o, v, z); for (let k = 0; k < nz; k++) g[(k * ny + j) * nx + i] = o[k];
  }
  return g;
}

// ------------------------------------------------------------------------------------------------ opening + components
function opening(solid, dist2, dims, r) {
  const { nx, ny, nz } = dims;
  const total = nx * ny * nz, r2 = r * r;
  const notEroded = new Uint8Array(total);
  for (let i = 0; i < total; i++) notEroded[i] = solid[i] && dist2[i] >= r2 ? 0 : 1;
  const d2 = edt3d(notEroded, nx, ny, nz); // distance to the nearest eroded (centre) voxel
  const opened = new Uint8Array(total);
  for (let i = 0; i < total; i++) opened[i] = solid[i] && d2[i] <= r2 ? 1 : 0;
  return opened;
}

export function components(mask, dims) {
  const { nx, ny, nz } = dims, total = nx * ny * nz;
  const label = new Int32Array(total), comps = [];
  const stack = new Int32Array(total);
  for (let s = 0; s < total; s++) {
    if (!mask[s] || label[s]) continue;
    const id = comps.length + 1; let sp = 0, n = 0;
    stack[sp++] = s; label[s] = id;
    const list = [];
    while (sp) {
      const c = stack[--sp]; list.push(c); n++;
      const x = c % nx, y = ((c / nx) | 0) % ny, z = (c / (nx * ny)) | 0;
      if (x > 0 && mask[c - 1] && !label[c - 1]) { label[c - 1] = id; stack[sp++] = c - 1; }
      if (x < nx - 1 && mask[c + 1] && !label[c + 1]) { label[c + 1] = id; stack[sp++] = c + 1; }
      if (y > 0 && mask[c - nx] && !label[c - nx]) { label[c - nx] = id; stack[sp++] = c - nx; }
      if (y < ny - 1 && mask[c + nx] && !label[c + nx]) { label[c + nx] = id; stack[sp++] = c + nx; }
      if (z > 0 && mask[c - nx * ny] && !label[c - nx * ny]) { label[c - nx * ny] = id; stack[sp++] = c - nx * ny; }
      if (z < nz - 1 && mask[c + nx * ny] && !label[c + nx * ny]) { label[c + nx * ny] = id; stack[sp++] = c + nx * ny; }
    }
    comps.push({ id, cells: list });
  }
  return { label, comps };
}

// ------------------------------------------------------------------------------------------------ plane fit (PCA)
function planeFit(points) {
  const n = points.length / 3;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += points[i * 3]; cy += points[i * 3 + 1]; cz += points[i * 3 + 2]; }
  cx /= n; cy /= n; cz /= n;
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let i = 0; i < n; i++) {
    const x = points[i * 3] - cx, y = points[i * 3 + 1] - cy, z = points[i * 3 + 2] - cz;
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;
  }
  // smallest eigenvector of the covariance by power iteration on (trace*I - C)
  const tr = xx + yy + zz;
  const M = [tr - xx, -xy, -xz, -xy, tr - yy, -yz, -xz, -yz, tr - zz];
  let v = [0.577, 0.577, 0.577];
  for (let it = 0; it < 60; it++) {
    const w = [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
    const l = Math.hypot(w[0], w[1], w[2]) || 1; v = [w[0] / l, w[1] / l, w[2] / l];
  }
  return { n: v, c: [cx, cy, cz] };
}

/** dominant plane of a point cloud (RANSAC, then least squares on the inliers): the base the part grows out of */
function ransacPlane(points, vs) {
  const n = points.length / 3;
  if (n < 6) { const f = planeFit(points); f.planarity = 1; return f; }
  let best = null, bestCount = -1;
  let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const P = (i) => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
  for (let it = 0; it < 80; it++) {
    const a = P((rnd() * n) | 0), b = P((rnd() * n) | 0), c = P((rnd() * n) | 0);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let nn = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const l = Math.hypot(...nn); if (l < 1e-9) continue; nn = nn.map((v) => v / l);
    let cnt = 0;
    for (let i = 0; i < n; i++) { const q = P(i); if (Math.abs((q[0] - a[0]) * nn[0] + (q[1] - a[1]) * nn[1] + (q[2] - a[2]) * nn[2]) < 1.3 * vs) cnt++; }
    if (cnt > bestCount) { bestCount = cnt; best = { n: nn, a }; }
  }
  if (!best) { const f = planeFit(points); f.planarity = 0; return f; }
  const inl = [];
  for (let i = 0; i < n; i++) { const q = P(i); if (Math.abs((q[0] - best.a[0]) * best.n[0] + (q[1] - best.a[1]) * best.n[1] + (q[2] - best.a[2]) * best.n[2]) < 1.3 * vs) inl.push(q[0], q[1], q[2]); }
  const fit = planeFit(new Float32Array(inl));
  fit.planarity = inl.length / 3 / n;
  return fit;
}

/** protrusion candidates (plug cuts) on a voxelised solid */
export function protrusions(vox, opts = {}) {
  const { N = 100, scales = [0.022, 0.035, 0.05, 0.07, 0.1], minFrac = 0.004, maxParts = 8 } = opts;
  const dims = { nx: vox.nx, ny: vox.ny, nz: vox.nz };
  const total = vox.nx * vox.ny * vox.nz;
  if (vox.count < 200) return { voxel: { vs: vox.vs, count: vox.count }, parts: [] };
  const fg = new Uint8Array(total); for (let i = 0; i < total; i++) fg[i] = vox.solid[i] ? 1 : 0;
  const dist2 = edt3d(fg, vox.nx, vox.ny, vox.nz);
  const cand = [];
  const cellPos = (c) => { const x = c % vox.nx, y = ((c / vox.nx) | 0) % vox.ny, z = (c / (vox.nx * vox.ny)) | 0; return [vox.origin[0] + (x + 0.5) * vox.vs, vox.origin[1] + (y + 0.5) * vox.vs, vox.origin[2] + (z + 0.5) * vox.vs]; };
  const nb = [1, -1, vox.nx, -vox.nx, vox.nx * vox.ny, -vox.nx * vox.ny];

  for (const frac of scales) {
    const r = Math.max(1.5, (frac * N)); // radius in voxels (N voxels along the longest side)
    const opened = opening(vox.solid, dist2, dims, r);
    const resid = new Uint8Array(total);
    for (let i = 0; i < total; i++) resid[i] = vox.solid[i] && !opened[i] ? 1 : 0;
    // thin skins left by the voxel opening (and rounded corners) would glue unrelated features together: open the residue once more
    const rd2 = edt3d(resid, vox.nx, vox.ny, vox.nz);
    const clean = opening(resid, rd2, dims, Math.max(1.2, 0.12 * r));
    const { label, comps } = components(clean, dims);
    for (const comp of comps) {
      const cells = comp.cells, vol = cells.length;
      if (vol < Math.max(40, minFrac * vox.count) || vol > 0.3 * vox.count) continue;
      let maxD = 0; for (const c of cells) if (dist2[c] > maxD) maxD = dist2[c];
      if (Math.sqrt(maxD) < 1.6) continue; // sharp slivers (rounded corners of the opening), not parts
      // contact patch: opened voxels touching the component
      const iface = new Set();
      for (const c of cells) for (const o of nb) { const q = c + o; if (q >= 0 && q < total && opened[q]) iface.add(q); }
      if (iface.size < 12) continue;
      const ifPts = new Float32Array(iface.size * 3); let ii = 0;
      for (const q of iface) { const p = cellPos(q); ifPts[ii++] = p[0]; ifPts[ii++] = p[1]; ifPts[ii++] = p[2]; }
      const cPts = new Float32Array(vol * 3); let cc = 0, mx = 0, my = 0, mz = 0;
      for (const c of cells) { const p = cellPos(c); cPts[cc++] = p[0]; cPts[cc++] = p[1]; cPts[cc++] = p[2]; mx += p[0]; my += p[1]; mz += p[2]; }
      mx /= vol; my /= vol; mz /= vol;
      let plane = ransacPlane(ifPts, vox.vs);
      // orient the normal away from the rest (towards the component)
      if (plane.planarity < 0.55) continue; // the contact is not a flat patch: no clean cut exists
      const toC = [mx - plane.c[0], my - plane.c[1], mz - plane.c[2]];
      if (plane.n[0] * toC[0] + plane.n[1] * toC[1] + plane.n[2] * toC[2] < 0) plane.n = plane.n.map((v) => -v);
      const n = plane.n;
      // plane position: the lowest part of the residue along n (2 % quantile, ignores stray voxels)
      const proj = []; for (let i = 0; i < vol; i++) proj.push(cPts[i * 3] * n[0] + cPts[i * 3 + 1] * n[1] + cPts[i * 3 + 2] * n[2]);
      const sorted = proj.slice().sort((a, b) => a - b);
      const d = sorted[Math.floor(sorted.length * 0.02)];
      const top = sorted[sorted.length - 1];
      // base footprint: residue voxels within 2.5 voxels of the plane, plus the interface, projected to (u, v)
      const basis = frameOf(n);
      const base = [];
      const tol = 2.5 * vox.vs;
      for (let i = 0; i < vol; i++) if (proj[i] - d <= tol) base.push([cPts[i * 3] * basis.u[0] + cPts[i * 3 + 1] * basis.u[1] + cPts[i * 3 + 2] * basis.u[2], cPts[i * 3] * basis.v[0] + cPts[i * 3 + 1] * basis.v[1] + cPts[i * 3 + 2] * basis.v[2]]);
      if (base.length < 6) continue;
      const hull = convexHull(base);
      if (hull.length < 3) continue;
      const area = polyArea(hull) ;
      const height = top - d;
      const sizeAcross = Math.sqrt(area);
      const volume = vol * vox.vs ** 3;
      const ifaceArea = iface.size * vox.vs * vox.vs;
      cand.push({
        scale: frac, volume, volFrac: vol / vox.count, n, d, height, footprint: hull, baseArea: area, ifaceArea,
        planarity: plane.planarity, centroid: [mx, my, mz], extent: height / Math.max(sizeAcross, 1e-6),
        ...(opts.debug ? { cellsXYZ: Array.from(cPts) } : {}),
      });
    }
  }
  // rank + dedupe
  for (const c of cand) {
    // prefer parts that are clearly appendages: noticeable volume, and a base that is small next to their own size
    const rel = Math.min(1, (c.volFrac / 0.03) ** 0.6);
    c.score = rel * (0.55 + 0.45 * Math.min(1, c.extent / 0.8));
  }
  cand.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const c of cand) {
    const dup = kept.find((k) => dist3(k.centroid, c.centroid) < 0.5 * (Math.cbrt(k.volume) + Math.cbrt(c.volume)) * 0.5 && Math.min(k.volume, c.volume) / Math.max(k.volume, c.volume) > 0.35);
    if (!dup) kept.push(c);
  }
  const parts = kept.slice(0, maxParts).map((c, i) => ({ id: i + 1, ...c }));
  return { voxel: { vs: vox.vs, count: vox.count }, parts };
}

const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function polyArea(p) { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return Math.abs(a) / 2; }

/** right-handed orthonormal frame (u, v, n) for a unit normal. */
export function frameOf(n) {
  const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let u = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
  const l = Math.hypot(...u); u = u.map((x) => x / l);
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  return { u, v, n };
}

export function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = []; for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper = []; for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop(); return lower.concat(upper);
}


// ------------------------------------------------------------------------------------------------ envelope + oblique profiles
/** closed "outer shape": closing by `rc` voxels (plugs windows and gaps), then every enclosed cavity is filled. */
export function envelope(vox, rc) {
  const { nx, ny, nz } = vox, total = nx * ny * nz;
  let occ = vox.solid;
  if (rc > 0.5) {
    const empty = new Uint8Array(total); for (let i = 0; i < total; i++) empty[i] = occ[i] ? 0 : 1;
    const d2 = edt3d(empty, nx, ny, nz);                       // distance to the nearest solid voxel
    const dil = new Uint8Array(total); for (let i = 0; i < total; i++) dil[i] = d2[i] <= rc * rc ? 1 : 0;
    const inside = edt3d(dil, nx, ny, nz);                     // distance to the nearest non-dilated voxel
    occ = new Uint8Array(total); for (let i = 0; i < total; i++) occ[i] = dil[i] && inside[i] > rc * rc ? 1 : (vox.solid[i] ? 1 : 0);
  }
  // fill cavities that are not connected to the outside (6-neighbour flood from the padded border)
  const outside = new Uint8Array(total), stack = new Int32Array(total); let sp = 0;
  for (let i = 0; i < nx * ny; i++) { /* z = 0 plane */ if (!occ[i]) { outside[i] = 1; stack[sp++] = i; } }
  while (sp) {
    const c = stack[--sp]; const x = c % nx, y = ((c / nx) | 0) % ny, z = (c / (nx * ny)) | 0;
    const tryPush = (q) => { if (!outside[q] && !occ[q]) { outside[q] = 1; stack[sp++] = q; } };
    if (x > 0) tryPush(c - 1); if (x < nx - 1) tryPush(c + 1);
    if (y > 0) tryPush(c - nx); if (y < ny - 1) tryPush(c + nx);
    if (z > 0) tryPush(c - nx * ny); if (z < nz - 1) tryPush(c + nx * ny);
  }
  const out = new Uint8Array(total); let count = 0;
  for (let i = 0; i < total; i++) if (!outside[i]) { out[i] = 1; count++; }
  return { ...vox, solid: out, count };
}


/**
 * "Visual hull" fill for thin-walled / hollow models: a voxel counts as inside when, along ALL THREE axes, it lies between the
 * first and the last surface hit of its ray. Cavities and windows that a ray can pass through along at least one axis stay open,
 * but the hollow body of a printed shell becomes a solid outer shape. Used only for analysis, never for cutting.
 */
export function visualHull(vox) {
  const { nx, ny, nz, solid } = vox;
  const total = nx * ny * nz, mask = new Uint8Array(total).fill(1);
  const span = (len, stride, base) => { // returns [first,last] solid index along a line or null
    let a = -1, b = -1;
    for (let k = 0; k < len; k++) if (solid[base + k * stride]) { if (a < 0) a = k; b = k; }
    return a < 0 ? null : [a, b];
  };
  const apply = (len, stride, base) => {
    const r = span(len, stride, base);
    for (let k = 0; k < len; k++) if (!r || k < r[0] || k > r[1]) mask[base + k * stride] = 0;
  };
  for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) apply(nx, 1, (z * ny + y) * nx);
  for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) apply(ny, nx, z * nx * ny + x);
  for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) apply(nz, nx * ny, y * nx + x);
  let count = 0; for (let i = 0; i < total; i++) if (mask[i]) count++;
  return { ...vox, solid: mask, count };
}

/** cross-section area along direction `dir` from voxel counts (bin width = one voxel). Returns a splitdetect-style profile. */
export function dirProfile(vox, dir) {
  const { nx, ny, nz, vs, origin, solid } = vox;
  let lo = Infinity, hi = -Infinity;
  const hOf = (x, y, z) => (origin[0] + (x + 0.5) * vs) * dir[0] + (origin[1] + (y + 0.5) * vs) * dir[1] + (origin[2] + (z + 0.5) * vs) * dir[2];
  for (const cx of [0, nx - 1]) for (const cy of [0, ny - 1]) for (const cz of [0, nz - 1]) { const h = hOf(cx, cy, cz); if (h < lo) lo = h; if (h > hi) hi = h; }
  const aligned = dir.some((v) => Math.abs(Math.abs(v) - 1) < 1e-6);
  const SUB = aligned ? 1 : 8;   // oblique: histogram on a 4x finer grid, then every voxel is spread over the real width of its projected cube
  if (!aligned) lo -= vs;
  const bins = Math.ceil((hi - lo) / vs) + (aligned ? 1 : 3), fb = bins * SUB, f = vs / SUB, cnt = new Float64Array(fb);
  let i = 0;
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) if (solid[i]) { if (aligned) cnt[Math.floor((hOf(x, y, z) - lo) / f + 1e-4)]++; else { const t = (hOf(x, y, z) - lo) / f - 0.5, k = Math.max(0, Math.min(fb - 2, Math.floor(t))), r = Math.max(0, Math.min(1, t - k)); cnt[k] += 1 - r; cnt[k + 1] += r; } }   // oblique: linear split between the two nearest fine bins (no quantisation steps)
  let fine = cnt;
  if (!aligned) {
    // a cube projected on `dir` has the density of three box kernels of width vs*|d_i|: convolve the histogram with them (removes the lattice stair-steps)
    for (const d of dir) {
      const w = Math.abs(d) * SUB; if (w < 1e-3) continue;
      const C = new Float64Array(fb + 1); for (let k = 0; k < fb; k++) C[k + 1] = C[k] + fine[k];
      const at = (t) => { if (t <= 0) return 0; if (t >= fb) return C[fb]; const k = Math.floor(t); return C[k] + (C[k + 1] - C[k]) * (t - k); };
      const nf = new Float64Array(fb);
      for (let k = 0; k < fb; k++) nf[k] = (at(k + 0.5 + w / 2) - at(k + 0.5 - w / 2)) / w;   // conserves the total count; the box is centred on the bin
      fine = nf;
    }
  }
  const tot = new Float64Array(bins);
  for (let k = 0; k < fb; k++) tot[Math.floor(k / SUB)] += fine[k];
  // trim empty ends
  let a = 0, b = bins - 1; while (a < b && tot[a] < 1e-6) a++; while (b > a && tot[b] < 1e-6) b--;
  const n = b - a + 1, area = new Float64Array(n);
  for (let k = 0; k < n; k++) area[k] = tot[a + k] * vs * vs;
  let volume = 0; for (let k = 0; k < n; k++) volume += area[k] * vs;
  return { dir, lo: lo + a * vs, hi: lo + (b + 1) * vs, dz: vs, n, area, volume, axis: -1 };
}

const FIB = (K) => { const out = []; const g = Math.PI * (3 - Math.sqrt(5)); for (let i = 0; i < K; i++) { const z = 1 - (i + 0.5) / K, r = Math.sqrt(1 - z * z); out.push([r * Math.cos(g * i), z, r * Math.sin(g * i)]); } return out; };
const BASE_DIRS = (() => {
  const s2 = Math.SQRT1_2, s3 = 1 / Math.sqrt(3), d = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const a of [1, -1]) { d.push([s2, a * s2, 0], [s2, 0, a * s2], [0, s2, a * s2]); }
  d.push([s3, s3, s3], [s3, s3, -s3], [s3, -s3, s3], [-s3, s3, s3]);
  return d;
})();

function perturb(dir, ang) {
  const B = frameOf(dir), out = [];
  for (let k = 0; k < 8; k++) {
    const t = (k / 8) * 2 * Math.PI, ca = Math.cos(ang), sa = Math.sin(ang);
    out.push([0, 1, 2].map((i) => dir[i] * ca + sa * (B.u[i] * Math.cos(t) + B.v[i] * Math.sin(t))));
  }
  return out;
}

/** plane candidates (any orientation) from the voxel envelope: steps and necks of the cross-section area. */
export function planeCandidates(vox, { maxCandidates = 8, minScore = 0.2 } = {}) {
  const all = [];
  const evalDir = (dir) => {
    const p = dirProfile(vox, dir);
    return candidatesFromProfile(p, { stepRatio: 0.6, minFrac: 0.008 }).map((c) => ({ ...c, n: dir.slice(), d: c.offset, span: p.hi - p.lo, kind: c.kind }));
  };
  for (const dir of BASE_DIRS) all.push(...evalDir(dir));
  // refine the best ones: small tilts around the direction, keep the variant with the best score near the same place
  all.sort((a, b) => b.score - a.score);
  const seeds = all.filter((c) => c.score >= minScore * 0.8).slice(0, 12);
  const refined = [];
  const c0r = [vox.origin[0] + vox.nx * vox.vs / 2, vox.origin[1] + vox.ny * vox.vs / 2, vox.origin[2] + vox.nz * vox.vs / 2];
  for (const seed of seeds) {
    let best = seed;
    for (const ang of [0.14, 0.07]) {
      for (const dir of perturb(best.n, ang)) {
        for (const c of evalDir(dir)) {
          const sameSpot = (() => { const t = c.d - (c.n[0] * c0r[0] + c.n[1] * c0r[1] + c.n[2] * c0r[2]); const dn = c.n[0] * best.n[0] + c.n[1] * best.n[1] + c.n[2] * best.n[2]; return Math.abs(best.n[0] * c0r[0] + best.n[1] * c0r[1] + best.n[2] * c0r[2] + dn * t - best.d) < 0.08 * best.span; })();
          if (sameSpot && c.score > best.score + 0.06) best = c;
        }
      }
    }
    refined.push(best);
  }
  const pool = refined.concat(all);
  pool.sort((a, b) => b.score - a.score);
  const kept = [];
  // plane offsets are measured from the coordinate origin, so compare the planes where they pass the model's centre
  const c0 = [vox.origin[0] + vox.nx * vox.vs / 2, vox.origin[1] + vox.ny * vox.vs / 2, vox.origin[2] + vox.nz * vox.vs / 2];
  const dotv = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const similar = (a, b) => {
    const dn = dotv(a.n, b.n);
    if (Math.abs(dn) < 0.94) return false;
    const t = a.d - dotv(a.n, c0);                       // signed distance of plane a from the centre along a.n
    const dd = Math.abs(dotv(b.n, c0) + dn * t - b.d);   // that point against plane b
    return dd < 0.07 * a.span;
  };
  for (const c of pool) { if (c.score < minScore) continue; if (!kept.some((k) => similar(k, c))) kept.push(c); if (kept.length >= maxCandidates) break; }
  return kept.map((c) => ({ kind: c.kind, n: c.n, d: c.d, score: c.score, interfaceArea: c.interfaceArea, bodyArea: c.bodyArea, ratio: c.ratio, volumeLow: c.volumeLow, volumeHigh: c.volumeHigh }));
}
