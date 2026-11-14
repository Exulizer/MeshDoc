/**
 * splitanalyze.js – one list of suggested cuts for ANY mesh, from two detectors:
 *   plane cuts   (kind 'step' | 'neck')  – the cross-section area along many directions jumps or dips (splitparts.planeCandidates)
 *   part cuts    (kind 'plug')           – a compact protrusion (chimney, cabin, eye, handle ...) that sticks out of a bigger body
 *                                          (splitparts.protrusions). It is cut out with a bounded cutter (footprint prism).
 * Every candidate carries a ready-to-use `cut` ({n, d} or {n, d, plug}) for split.js. Nothing is applied automatically.
 *
 * Pure JS (no DOM, no three.js).
 */
import { allPeaks } from './splitpeaks.js?v=2.0.0';
import { voxelize, envelope, visualHull, planeCandidates, protrusions, frameOf, components, convexHull } from './splitparts.js?v=2.0.0';

const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** reduce a convex polygon to at most `max` vertices by dropping the vertex that removes the least area */
export function simplifyHull(hull, max = 12) {
  let p = hull.slice();
  const area3 = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  while (p.length > max) {
    let bi = 0, ba = Infinity;
    for (let i = 0; i < p.length; i++) {
      const a = area3(p[(i + p.length - 1) % p.length], p[i], p[(i + 1) % p.length]);
      if (a < ba) { ba = a; bi = i; }
    }
    p.splice(bi, 1);
  }
  return p;
}

/** grow a convex polygon outwards by `m` (vertices pushed away from the centroid by the margin) */
export function inflateHull(hull, m) {
  let cx = 0, cy = 0; for (const q of hull) { cx += q[0]; cy += q[1]; }
  cx /= hull.length; cy /= hull.length;
  return hull.map(([x, y]) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + (dx / l) * m, y + (dy / l) * m]; });
}

/** volume and centroid of the voxels on one side of the plane n·p = d (sign +1: n·p > d) */
function sideStats(vox, n, d, sign) {
  const { nx, ny, nz, vs, origin, solid } = vox;
  let cnt = 0, sx = 0, sy = 0, sz = 0, i = 0;
  for (let z = 0; z < nz; z++) {
    const pz = origin[2] + (z + 0.5) * vs;
    for (let y = 0; y < ny; y++) {
      const py = origin[1] + (y + 0.5) * vs;
      for (let x = 0; x < nx; x++, i++) {
        if (!solid[i]) continue;
        const px = origin[0] + (x + 0.5) * vs;
        if ((n[0] * px + n[1] * py + n[2] * pz - d) * sign > 0) { cnt++; sx += px; sy += py; sz += pz; }
      }
    }
  }
  return cnt ? { volume: cnt * vs ** 3, centroid: [sx / cnt, sy / cnt, sz / cnt] } : { volume: 0, centroid: [0, 0, 0] };
}


const hullArea = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return Math.abs(a) / 2; };

/**
 * A part that stands on a deck / base plate (cabin on a hull deck) often has lower pieces that are still part of it (steps, a rear
 * wall with a pit) and sits next to things that are NOT (the gunwale around the deck, a raised bow deck). The deck is the highest layer
 * below the cut plane where a ring around the part's footprint is mostly solid; the cut moves down onto it. Raised pieces between
 * deck and plane that lie outside the footprint are added when they are islands (not connected to the outline of the base = gunwale/bow),
 * and they touch the footprint.
 * @returns {null|{level:number, cells:number[]}} level = height of the deck top along the axis (in "nn" terms)
 */
function extendToDeck(vox, a, s, dd, mainCells, hullUV, B, top) {
  const { nx, ny, nz, vs, origin, solid } = vox, dims = [nx, ny, nz], stride = [1, nx, nx * ny], total = nx * ny * nz;
  const cx = (c) => c % nx, cy = (c) => ((c / nx) | 0) % ny, cz = (c) => (c / (nx * ny)) | 0;
  const posOf = (c) => [origin[0] + (cx(c) + 0.5) * vs, origin[1] + (cy(c) + 0.5) * vs, origin[2] + (cz(c) + 0.5) * vs];
  const layerOf = (c) => Math.floor((s * posOf(c)[a] - dd) / vs);
  const maxDown = Math.ceil(0.7 * (top - dd) / vs);
  const inHull = (h, p) => { let sg = 0; for (let i = 0; i < h.length; i++) { const q = h[(i + 1) % h.length], cr = (q[0] - h[i][0]) * (p[1] - h[i][1]) - (q[1] - h[i][1]) * (p[0] - h[i][0]); if (Math.abs(cr) < 1e-9) continue; const sc = cr > 0 ? 1 : -1; if (!sg) sg = sc; else if (sc !== sg) return false; } return true; };
  const big = inflateHull(hullUV, vs * 6);
  const uv = (c) => { const p = posOf(c); return [dot(B.u, p), dot(B.v, p)]; };
  const cache = new Map(); const uvOf = (c) => { const key = c; let r = cache.get(key); if (!r) { r = uv(c); cache.set(key, r); } return r; };
  // ring fraction per layer: cells in the band around the footprint (the same band for every layer of one column)
  const ringTot = new Map(), ringSolid = new Map(), seenCol = new Set();
  const colKey = (c) => { const p = posOf(c); return [0, 1, 2].filter((i) => i !== a).map((i) => Math.round((p[i] - origin[i]) / vs)).join(','); };
  let ringCols = 0;
  for (let c = 0; c < total; c++) {
    const L = layerOf(c); if (L >= 0 || L < -maxDown) continue;
    const p = uvOf(c); if (!inHull(big, p) || inHull(hullUV, p)) continue;
    ringTot.set(L, (ringTot.get(L) || 0) + 1); if (solid[c]) ringSolid.set(L, (ringSolid.get(L) || 0) + 1);
  }
  let k = null;
  for (let L = -1; L >= -maxDown; L--) { const t = ringTot.get(L) || 0; if (t >= 20 && (ringSolid.get(L) || 0) / t >= 0.7) { k = L; break; } }
  if (k === null || k > -3) return null;
  const level = dd + (k + 1) * vs;
  // outline of the base = the layer under the deck; cells close to "outside" are rim (gunwale)
  const o1 = (a + 1) % 3, o2 = (a + 2) % 3, d1 = dims[o1], d2 = dims[o2];
  const sil = new Uint8Array(d1 * d2);
  for (let c = 0; c < total; c++) if (solid[c] && layerOf(c) === k) sil[((c / stride[o1]) | 0) % d1 + d1 * (((c / stride[o2]) | 0) % d2)] = 1;
  // only what is connected to the grid border is outside (a pit or window inside the base is not)
  const outside = new Uint8Array(d1 * d2), oq = [];
  for (let i = 0; i < d1; i++) for (const j of [0, d2 - 1]) if (!sil[i + d1 * j] && !outside[i + d1 * j]) { outside[i + d1 * j] = 1; oq.push(i + d1 * j); }
  for (let j = 0; j < d2; j++) for (const i of [0, d1 - 1]) if (!sil[i + d1 * j] && !outside[i + d1 * j]) { outside[i + d1 * j] = 1; oq.push(i + d1 * j); }
  for (let h = 0; h < oq.length; h++) { const c = oq[h], i = c % d1, j = (c / d1) | 0; for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= d1 || jj >= d2) continue; const m = ii + d1 * jj; if (!sil[m] && !outside[m]) { outside[m] = 1; oq.push(m); } } }
  const dist = new Int16Array(d1 * d2).fill(999);
  for (let i = 0; i < d1 * d2; i++) if (outside[i]) dist[i] = 0;
  for (let pass = 0; pass < 2; pass++) {
    const r2 = pass ? [d2 - 1, -1, -1] : [0, d2, 1], r1 = pass ? [d1 - 1, -1, -1] : [0, d1, 1];
    for (let j = r2[0]; j !== r2[1]; j += r2[2]) for (let i = r1[0]; i !== r1[1]; i += r1[2]) {
      let v = dist[i + d1 * j];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj;
        v = Math.min(v, ii < 0 || jj < 0 || ii >= d1 || jj >= d2 ? 1 : dist[ii + d1 * jj] + 1);
      }
      dist[i + d1 * j] = v;
    }
  }
  const rim = 4, isRim = (c) => dist[((c / stride[o1]) | 0) % d1 + d1 * (((c / stride[o2]) | 0) % d2)] < rim;
  // slab cells (between deck and plane) outside the footprint, grouped into 6-connected islands
  const slab = (c) => solid[c] && layerOf(c) >= k + 1 && layerOf(c) <= -1;
  const seen = new Uint8Array(total), cells = [];
  const near = inflateHull(hullUV, vs * 1.6);
  for (let c0 = 0; c0 < total; c0++) {
    if (seen[c0] || !slab(c0) || inHull(hullUV, uvOf(c0))) continue;
    const q = [c0]; seen[c0] = 1; let touchRim = false, touch = false;
    for (let h = 0; h < q.length; h++) {
      const c = q[h]; if (isRim(c)) touchRim = true; if (inHull(near, uvOf(c))) touch = true;
      const x = cx(c), y = cy(c), z = cz(c);
      const nb = [x > 0 ? c - 1 : -1, x < nx - 1 ? c + 1 : -1, y > 0 ? c - nx : -1, y < ny - 1 ? c + nx : -1, z > 0 ? c - nx * ny : -1, z < nz - 1 ? c + nx * ny : -1];
      for (const m of nb) if (m >= 0 && !seen[m] && slab(m) && !inHull(hullUV, uvOf(m))) { seen[m] = 1; q.push(m); }
    }
    if (!touchRim && touch) for (const c of q) cells.push(c);
  }
  return { level, cells };
}

/**
 * Bounded version of a plane cut: only the ONE connected piece that stands on the plane (the larger-volume-less side) is cut out,
 * as a footprint prism. Everything else that happens to lie on the same side of the plane (the bow rim of a hull next to a cabin,
 * a second leg ...) stays with the rest instead of being glued to the part.
 * @param {object} vox voxel grid (analysis envelope)
 * @param {number[]} n plane normal, {number} d offset; `side` +1/-1 forces the part side (default: the smaller-volume side)
 * @returns {null|{n,d,plug,volume,centroid,area,height,otherFrac}}  null when the side has no usable piece
 */

export function boundedPart(vox, n, d, { side = 0, force = false, minOther = 0.02, footAbove = -Infinity, target = 0, deck = false } = {}) {
  const { nx, ny, nz, vs, origin, solid } = vox, total = nx * ny * nz;
  if (!side) side = sideStats(vox, n, d, +1).volume <= sideStats(vox, n, d, -1).volume ? +1 : -1;
  const nn = n.map((v) => v * side), dd = d * side;
  const mask = new Uint8Array(total); let cnt = 0, i = 0;
  for (let z = 0; z < nz; z++) {
    const pz = origin[2] + (z + 0.5) * vs;
    for (let y = 0; y < ny; y++) {
      const py = origin[1] + (y + 0.5) * vs;
      for (let x = 0; x < nx; x++, i++) {
        if (solid[i] && nn[0] * (origin[0] + (x + 0.5) * vs) + nn[1] * py + nn[2] * pz > dd) { mask[i] = 1; cnt++; }
      }
    }
  }
  if (!cnt) return null;
  const { comps } = components(mask, { nx, ny, nz });
  let main = comps[0];
  if (target > 0) { // the piece that matches the part we are looking for (not just the biggest one above the plane)
    let best = Infinity;
    for (const c of comps) { if (c.cells.length < 4) continue; const e = Math.abs(Math.log((c.cells.length * vs ** 3) / target)); if (e < best) { best = e; main = c; } }
  } else for (const c of comps) if (c.cells.length > main.cells.length) main = c;
  const otherFrac = (cnt - main.cells.length) / main.cells.length;
  if (!force && otherFrac < minOther) return null;
  const B = frameOf(nn);
  const pt = (c) => [origin[0] + ((c % nx) + 0.5) * vs, origin[1] + (((c / nx) | 0) % ny + 0.5) * vs, origin[2] + (((c / (nx * ny)) | 0) + 0.5) * vs];
  const base = [], baseAbove = []; let top = -Infinity, mx = 0, my = 0, mz = 0;
  for (const c of main.cells) {
    const p = pt(c), h = dot(nn, p);
    mx += p[0]; my += p[1]; mz += p[2];
    if (h > top) top = h;
    base.push([dot(B.u, p), dot(B.v, p)]); // whole piece, so roof overhangs are inside the footprint too
    if (h - dd > footAbove) baseAbove.push(base[base.length - 1]);
  }
  if (base.length < 6) return null;
  let deckInfo = null, nCells = main.cells.length;
  if (deck) {
    const a = nn.findIndex((v) => Math.abs(v) > 0.99);
    if (a >= 0) {
      const r = extendToDeck(vox, a, Math.sign(nn[a]), dd, main.cells, inflateHull(convexHull(base), vs * 0.9), B, top);
      if (r && r.cells.length) {
        deckInfo = { level: r.level, top };
        for (const c of r.cells) { const p = pt(c); base.push([dot(B.u, p), dot(B.v, p)]); baseAbove.push(base[base.length - 1]); mx += p[0]; my += p[1]; mz += p[2]; }
        nCells += r.cells.length;
      }
    }
  }
  const hull0 = convexHull(baseAbove.length >= 6 ? baseAbove : base); if (hull0.length < 3) return null;
  const hull = simplifyHull(inflateHull(hull0, vs * (deckInfo ? 1.4 : 0.9)), 28);
  const k = nCells, dEff = deckInfo ? deckInfo.level : dd;
  return {
    n: nn, d: dEff, otherFrac, volume: k * vs ** 3, centroid: [mx / k, my / k, mz / k], area: hullArea(hull), height: top - dEff + vs,
    plug: { u: B.u, v: B.v, hull, height: top - dEff + 2 * vs }, deck: deckInfo,
  };
}

/**
 * An appendage that stands on a SLOPED surface (chimney on a slanted roof, a knob on a curved lid) has to be cut off flush with that surface,
 * not with a horizontal plane. Fits a plane through the body's surface in a ring around the appendage and returns the bounded cut along it
 * (same shape as boundedPart), or null when there is no clear slope / not enough surface to fit.
 */
export function snapToSurface(vox, n, d, target = 0) {
  const { nx, ny, nz, vs, origin, solid } = vox;
  const hi = sideStats(vox, n, d, +1), lo = sideStats(vox, n, d, -1);
  if (Math.min(hi.volume, lo.volume) > 0.2 * (hi.volume + lo.volume)) return null; // only real appendages
  const up = hi.volume <= lo.volume;
  const a = up ? n.slice() : n.map((v) => -v);
  const bp0 = boundedPart(vox, a, up ? d : -d, { side: 1, force: true, target });
  if (!bp0) return null;
  const B = frameOf(a), dd = bp0.d;
  const hull = bp0.plug.hull; let cu = 0, cv = 0; for (const q of hull) { cu += q[0]; cv += q[1]; } cu /= hull.length; cv /= hull.length;
  const r = Math.sqrt(bp0.area / Math.PI);
  // highest body cell per (u, v) column, below / at the plane: the roof surface
  const cols = new Map();
  let i = 0;
  for (let z = 0; z < nz; z++) { const pz = origin[2] + (z + 0.5) * vs;
    for (let y = 0; y < ny; y++) { const py = origin[1] + (y + 0.5) * vs;
      for (let x = 0; x < nx; x++, i++) {
        if (!solid[i]) continue;
        const px = origin[0] + (x + 0.5) * vs;
        const h = a[0] * px + a[1] * py + a[2] * pz;
        if (h > dd + 1.5) continue;
        const u = B.u[0] * px + B.u[1] * py + B.u[2] * pz, v = B.v[0] * px + B.v[1] * py + B.v[2] * pz;
        const rr = Math.hypot(u - cu, v - cv);
        if (rr < 1.4 * r || rr > 3.4 * r + 2 * vs || h < dd - 5) continue;
        const key = Math.round(u / vs) * 100000 + Math.round(v / vs);
        const old = cols.get(key);
        if (!old || h > old[2]) cols.set(key, [u - cu, v - cv, h]);
      } } }
  let pts = [...cols.values()];
  // the surface must surround the part: a part at the edge of its body (half of the ring is empty air) gives no reliable slope
  const expected = Math.PI * ((3.4 * r) ** 2 - (1.4 * r) ** 2) / (vs * vs);
  if (pts.length < 14 || cols.size < 0.35 * expected) return null;
  let g = null;
  for (let it = 0; it < 4; it++) {
    // least squares h = h0 + gu*u + gv*v
    let sw = 0, su = 0, sv = 0, sh = 0, suu = 0, suv = 0, svv = 0, suh = 0, svh = 0;
    for (const [u, v, h] of pts) { sw++; su += u; sv += v; sh += h; suu += u * u; suv += u * v; svv += v * v; suh += u * h; svh += v * h; }
    const M = [[sw, su, sv], [su, suu, suv], [sv, suv, svv]], rhs = [sh, suh, svh];
    const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det3(M); if (Math.abs(D) < 1e-9) return null;
    const col = (k) => det3(M.map((row, ri) => row.map((val, ci) => (ci === k ? rhs[ri] : val))));
    g = { h0: col(0) / D, gu: col(1) / D, gv: col(2) / D };
    const res = pts.map(([u, v, h]) => h - (g.h0 + g.gu * u + g.gv * v));
    const keep = pts.filter((_, k) => Math.abs(res[k]) <= Math.max(0.6, 1.5 * vs));
    if (keep.length === pts.length || keep.length < 12) break;
    pts = keep;
  }
  const rms = Math.sqrt(pts.reduce((s2, [u, v, h]) => s2 + (h - (g.h0 + g.gu * u + g.gv * v)) ** 2, 0) / pts.length);
  const tilt = Math.atan(Math.hypot(g.gu, g.gv)) * 180 / Math.PI;
  if (tilt < 3.5 || tilt > 40 || rms > 0.45) return null;
  // plane through the fitted surface under the appendage (cell tops are half a voxel above the cell centres) plus a hair of clearance
  const hs = g.h0 + vs / 2 + 0.2;
  const nn = [a[0] - g.gu * B.u[0] - g.gv * B.v[0], a[1] - g.gu * B.u[1] - g.gv * B.v[1], a[2] - g.gu * B.u[2] - g.gv * B.v[2]];
  const l = Math.hypot(...nn); for (let k = 0; k < 3; k++) nn[k] /= l;
  const P = [cu * B.u[0] + cv * B.v[0] + hs * a[0], cu * B.u[1] + cv * B.v[1] + hs * a[1], cu * B.u[2] + cv * B.v[2] + hs * a[2]];
  const bp = boundedPart(vox, nn, dot(nn, P), { side: 1, force: true, footAbove: 1.2 * vs, target });
  if (bp) bp.tilt = tilt;
  return bp;
}

/** the height (along unit normal n) of the biggest flat face facing n within `tol` of `level` – the exact deck level; `level` when there is none */
function refineLevel(pos, idx, n, level, tol) {
  const nt = idx ? idx.length / 3 : pos.length / 9, bins = new Map(), bw = 0.05;
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  for (let t = 0; t < nt; t++) {
    const a = vi(t, 0) * 3, b = vi(t, 1) * 3, c = vi(t, 2) * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, len = Math.hypot(cx, cy, cz);
    if (len < 1e-12 || (cx * n[0] + cy * n[1] + cz * n[2]) / len < 0.99) continue;
    const h = (n[0] * (pos[a] + pos[b] + pos[c]) + n[1] * (pos[a + 1] + pos[b + 1] + pos[c + 1]) + n[2] * (pos[a + 2] + pos[b + 2] + pos[c + 2])) / 3;
    if (Math.abs(h - level) > tol) continue;
    const key = Math.round(h / bw); bins.set(key, (bins.get(key) || 0) + len / 2);
  }
  let best = null, ba = 0;
  for (const [k, a] of bins) { const sum = a + (bins.get(k - 1) || 0) + (bins.get(k + 1) || 0); if (sum > ba) { ba = sum; best = k; } }
  return best === null ? level : best * bw;
}

/**
 * The voxel fit of a sloped surface (roof under a chimney) is a few tenths of a millimetre and a few degrees off. This refits the plane on the real
 * triangles of that surface in a ring around the footprint (only faces that look the same way, within a height window of the first estimate),
 * so the cut sits on the roof and not above it. Returns {n, d, tilt} or null when there is not enough clean surface.
 */
function refineSurface(pos, idx, cut, centroidUV, R) {
  const N = cut.n, U = cut.plug.u, V = cut.plug.v, d0 = cut.d;
  const nt = idx ? idx.length / 3 : pos.length / 9, vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  const pts = [];
  for (let t = 0; t < nt; t++) {
    const a = vi(t, 0) * 3, b = vi(t, 1) * 3, c = vi(t, 2) * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, len = Math.hypot(cx, cy, cz);
    if (len < 1e-12 || (cx * N[0] + cy * N[1] + cz * N[2]) / len < 0.93) continue;
    const q = [(pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3];
    const h = dot(N, q), u = dot(U, q) - centroidUV[0], v = dot(V, q) - centroidUV[1], r = Math.hypot(u, v);
    if (r < 1.3 * R || r > 4 * R || h < d0 - 2.5 || h > d0 + 0.8) continue;
    pts.push([u, v, h, len / 2]);
  }
  if (pts.length < 30) return null;
  let co = null, use = pts;
  for (let it = 0; it < 3; it++) {
    // weighted least squares h = a u + b v + c
    let S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], T = [0, 0, 0];
    for (const [u, v, h, w] of use) { const f = [u, v, 1]; for (let i = 0; i < 3; i++) { T[i] += w * f[i] * h; for (let j = 0; j < 3; j++) S[i][j] += w * f[i] * f[j]; } }
    const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(S); if (Math.abs(D) < 1e-9) return null;
    co = [0, 1, 2].map((k) => { const M = S.map((r, i) => r.map((x, j) => (j === k ? T[i] : x))); return det(M) / D; });
    const res = pts.map((q) => q[2] - (co[0] * q[0] + co[1] * q[1] + co[2]));
    const sd = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / res.length);
    use = pts.filter((q, i) => Math.abs(res[i]) < Math.max(0.12, 1.5 * sd));
    if (use.length < 20) return null;
  }
  const rms = Math.sqrt(use.reduce((a, q) => a + (q[2] - (co[0] * q[0] + co[1] * q[1] + co[2])) ** 2, 0) / use.length);
  if (rms > 0.25) return null;
  const nv = [0, 1, 2].map((i) => N[i] - co[0] * U[i] - co[1] * V[i]), nl = Math.hypot(...nv);
  const n2 = nv.map((x) => x / nl);
  const tilt = Math.acos(Math.min(1, dot(n2, N))) * 180 / Math.PI;
  if (tilt > 25) return null;
  // plane through the fitted surface at the footprint centre (u=v=0 in the shifted frame): h = c, a hair above it
  const base = [0, 1, 2].map((i) => U[i] * centroidUV[0] + V[i] * centroidUV[1]);
  return { n: n2, d: dot(n2, base) + co[2] / nl + 0.05, rms };
}


/**
 * @param {Float32Array} pos flat xyz, Y-up mm
 * @param {Uint32Array|null} idx
 * @param {{N?:number, maxCandidates?:number}} opts N = voxels along the longest side
 * @returns {{vox:object, hollow:boolean, candidates:Array<object>}}
 */
/** voxel model of the mesh (fast, ~0.1 s): everything the plane tool needs; the detectors run on top of it (detectCandidates) */
export function prepareModel(pos, idx, N = 100) {
  const vox = voxelize(pos, idx, N);
  const filled = envelope(vox, 0);
  // a thin-walled / hollow model (e.g. a sliced print) has no solid cross-sections: close its windows first
  // (cavities that are open to the outside, like a hull interior, are not filled by that, so the visual hull decides)
  const vh = visualHull(filled);
  const hollow = vox.count > 0 && vh.count > filled.count * 1.1;
  return { env: hollow ? vh : filled, hollow };
}

export function analyzeModel(pos, idx, { N = 100, maxCandidates = 8 } = {}) {
  return detectCandidates(prepareModel(pos, idx, N), pos, idx, { N, maxCandidates });
}

/** the slow part (seconds): suggested cuts on the voxel model from prepareModel */
export function detectCandidates({ env, hollow }, pos, idx, { N = 100, maxCandidates = 8 } = {}) {
  const out = [];

  const diag = Math.hypot(env.nx, env.ny, env.nz) * env.vs;
  const planeList = [];
  const cen0 = [env.origin[0] + env.nx * env.vs / 2, env.origin[1] + env.ny * env.vs / 2, env.origin[2] + env.nz * env.vs / 2];
  for (const c of planeCandidates(env, { maxCandidates: 10 })) {
    // a few degrees of tilt are noise of the search: such a plane is made exactly straight (about the model centre)
    let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(c.n[i]) > Math.abs(c.n[k])) k = i;
    if (Math.abs(c.n[k]) > 0.99 && Math.abs(c.n[k]) < 1 - 1e-9) {
      const q = [0, 1, 2].map((i) => cen0[i] + c.n[i] * (c.d - dot(c.n, cen0)));
      const ax = [0, 0, 0]; ax[k] = Math.sign(c.n[k]);
      c.n = ax; c.d = dot(ax, q);
    }
    // the smaller side is "the part that comes off": its volume and centre identify the cut independent of the plane's tilt
    const hi = sideStats(env, c.n, c.d, +1), lo = sideStats(env, c.n, c.d, -1);
    const small = hi.volume <= lo.volume ? hi : lo;
    planeList.push({
      kind: c.kind, n: c.n, d: c.d, score: c.score, area: c.interfaceArea,
      volLow: lo.volume, volHigh: hi.volume, centroid: small.centroid, volume: small.volume,
      cut: { n: c.n.slice(), d: c.d },
    });
  }
  const sameThing = (a, b) => dist3(a.centroid, b.centroid) < 0.18 * diag && Math.abs(Math.log((a.volume + 1) / (b.volume + 1))) < 0.35;
  // a tilted plane has to be clearly good: diagonal search directions otherwise produce noise on boxy models
  const axisAligned = (n) => n.some((v) => Math.abs(v) > 0.97);
  for (const c of planeList.filter((q) => axisAligned(q.n) || q.score >= 0.65).sort((a, b) => b.score - a.score)) if (!out.some((k) => sameThing(k, c))) out.push(c);
  // when other loose material lies on the same side of the plane, cut out only the piece that stands on it (bounded cut)
  for (const c of out.slice(0, 5)) {
    // an appendage on a sloped surface is cut off flush with the slope
    const bp = (c.kind === 'step' && snapToSurface(env, c.n, c.d)) || boundedPart(env, c.n, c.d);
    if (!bp) continue;
    c.kind = 'plug'; c.bounded = true; c.tilt = bp.tilt; c.n = bp.n; c.d = bp.d; c.area = bp.area; c.height = bp.height;
    c.volume = bp.volume; c.centroid = bp.centroid;
    c.cut = { n: bp.n.slice(), d: bp.d, plug: bp.plug };
  }

  const plugs = [];
  for (const p of protrusions(env, { N, maxParts: 6, scales: [0.022, 0.035, 0.05, 0.07, 0.1, 0.13, 0.16, 0.2, 0.24] }).parts) {
    const B = frameOf(p.n);
    let n = p.n.slice(), d = p.d, hull = simplifyHull(inflateHull(p.footprint, env.vs * 0.9), 12), height = p.height + env.vs, area = p.baseArea;
    let plugFrame = { u: B.u, v: B.v };
    // the detector's direction is an estimate: a part that stands straight must be cut straight (a few degrees of noise looks like a leaning box)
    let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(n[i]) > Math.abs(n[k])) k = i;
    if (Math.abs(n[k]) > Math.cos(12 * Math.PI / 180) && Math.abs(n[k]) < 1 - 1e-9) {
      const ax = [0, 0, 0]; ax[k] = Math.sign(n[k]);
      // the footprint points lie on the old plane: re-express them in the straight frame, keep the part's own shape and height
      const W3 = p.footprint.map(([u, v]) => [0, 1, 2].map((i) => u * B.u[i] + v * B.v[i] + p.d * n[i]));
      const F = frameOf(ax);
      let dm = 0; for (const w of W3) dm += dot(ax, w); dm /= W3.length;
      const pts2 = W3.map((w) => [dot(F.u, w), dot(F.v, w)]);
      n = ax; d = dm; plugFrame = { u: F.u, v: F.v };
      hull = simplifyHull(inflateHull(pts2, env.vs * 0.9), 12);
    }
    plugs.push({
      kind: 'plug', n, d, score: p.score, area, volume: p.volume, centroid: p.centroid,
      height: p.height,
      cut: { n: n.slice(), d, plug: { u: plugFrame.u, v: plugFrame.v, hull, height } },
    });
  }
  // a plug that is the same thing as a plane candidate (same part on the same side, similar volume) is redundant
  const keepPlugs = plugs.filter((g) => !out.some((c) => {
    return sameThing(g, c) || (dot(g.centroid, c.n) > c.d === (c.volHigh <= c.volLow) && g.volume / (Math.min(c.volHigh, c.volLow) + 1) > 0.6 && g.volume / (Math.min(c.volHigh, c.volLow) + 1) < 1.6 && dist3(g.centroid, c.centroid) < 0.2 * diag);
  }));

  // parts found from the merge structure (cabin on a deck, chimney on a roof, a bow rim ...) come first: they are the whole connected piece
  const totVol = env.count * env.vs ** 3, ext = Math.max(env.nx, env.ny, env.nz) * env.vs;
  const peakList = [];
  for (const pk of allPeaks(env)) {
    if (pk.volume > 0.4 * totVol) continue;             // that is the body itself
    const bp = boundedPart(env, pk.n, pk.d - 0.05, { side: 1, force: true, target: pk.volume, deck: true });
    if (!bp) continue;
    if (bp.deck) { // the cut sits exactly on the deck (the flat face the part stands on), a hair above it
      const lv = refineLevel(pos, idx, bp.n, bp.deck.level, 1.0);
      bp.d = lv + 0.05; bp.height = bp.deck.top - bp.d + env.vs; bp.plug.height = bp.deck.top - bp.d + 2 * env.vs;
    }
    // a slope the surface really has (a roof) is followed, otherwise the cut stays straight
    const sl = bp.deck ? null : snapToSurface(env, bp.n, bp.d, pk.volume);
    let u = sl || bp;
    if (sl) { // refit on the real roof triangles: the voxel plane is a little too high / too steep
      const pl = sl.plug, cu = pl.hull.reduce((a, q) => a + q[0], 0) / pl.hull.length, cv = pl.hull.reduce((a, q) => a + q[1], 0) / pl.hull.length;
      const R = Math.sqrt(sl.area / Math.PI);
      const rf = refineSurface(pos, idx, sl, [cu, cv], R);
      if (rf) {
        u = { ...sl, n: rf.n, d: rf.d, tilt: Math.acos(Math.min(1, Math.abs(dot(rf.n, bp.n)))) * 180 / Math.PI };
        const B2 = frameOf(rf.n), U = sl.plug.u, V = sl.plug.v; // footprint carried over into the frame of the refitted plane
        u.plug = { ...sl.plug, u: B2.u, v: B2.v, hull: sl.plug.hull.map(([a, b]) => { const q = [0, 1, 2].map((i) => a * U[i] + b * V[i]); return [dot(B2.u, q), dot(B2.v, q)]; }) };
      }
    }
    const cand = {
      kind: 'plug', bounded: true, peak: true, n: u.n, d: u.d, tilt: sl ? u.tilt : undefined,
      score: 0.75 + 0.2 * Math.min(1, pk.height / (0.4 * ext)), area: u.area, height: u.height, volume: u.volume, centroid: u.centroid,
      cut: { n: u.n.slice(), d: u.d, plug: u.plug },
    };
    if (peakList.some((q) => sameThing(q, cand) || (dist3(q.centroid, cand.centroid) < 0.05 * diag && Math.abs(Math.log((q.volume + 1) / (cand.volume + 1))) < 0.15))) continue;
    peakList.push(cand);
  }
  // a peak that carries smaller peaks on top (a chimney on the cabin roof) does not take them along: they are cut out by their own cut
  const inHullUV = (h, p) => { let sg = 0; for (let i = 0; i < h.length; i++) { const q = h[(i + 1) % h.length], cr = (q[0] - h[i][0]) * (p[1] - h[i][1]) - (q[1] - h[i][1]) * (p[0] - h[i][0]); if (Math.abs(cr) < 1e-9) continue; const sc = cr > 0 ? 1 : -1; if (!sg) sg = sc; else if (sc !== sg) return false; } return true; };
  const insidePeak = (P, p) => { const pl = P.cut.plug; return dot(P.n, p) > P.d && inHullUV(pl.hull, [dot(pl.u, p), dot(pl.v, p)]); };
  for (const P of peakList) {
    const kids = peakList.filter((C) => C !== P && C.volume < 0.5 * P.volume && Math.abs(dot(C.n, P.n)) > 0.9 && insidePeak(P, C.centroid));
    if (!kids.length) continue;
    const kidCuts = kids.map((C) => ({ n: C.cut.n.slice(), d: C.cut.d, plug: C.cut.plug }));
    // roof top = highest cell of the part that is not part of a kid
    const { nx, ny, nz, vs, origin, solid } = env; let top = -Infinity, i = 0;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
      if (!solid[i]) continue;
      const p = [origin[0] + (x + 0.5) * vs, origin[1] + (y + 0.5) * vs, origin[2] + (z + 0.5) * vs];
      if (!insidePeak(P, p)) continue;
      if (kidCuts.some((k) => insidePeak({ n: k.n, d: k.d - 0.3, cut: k }, p))) continue;
      const h = dot(P.n, p); if (h > top) top = h;
    }
    if (top > P.d) {
      // the top of the part follows the surface the kid stands on (a sloped roof): a cap plane parallel to the kid's cut, just above the highest cell
      const big = kids.reduce((a, b) => (b.volume > a.volume ? b : a)), cn = big.cut.n.slice();
      let ctop = -Infinity, j = 0;
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, j++) {
        if (!solid[j]) continue;
        const p = [origin[0] + (x + 0.5) * vs, origin[1] + (y + 0.5) * vs, origin[2] + (z + 0.5) * vs];
        if (!insidePeak(P, p) || kidCuts.some((k) => insidePeak({ n: k.n, d: k.d - 0.3, cut: k }, p))) continue;
        const h = dot(cn, p); if (h > ctop) ctop = h;
      }
      P.height = top - P.d + env.vs;
      P.cut.plug = { ...P.cut.plug, height: top - P.d + 2 * env.vs, exclude: kidCuts, cap: { n: cn, d: ctop + 0.3 * vs } };
      P.hasKids = kids.length;
    }
  }
  // a cut must not slice through another part we found (a cut across the whole stern would split the cabin): the better-scored one wins
  {
    const { nx, ny, nz, vs, origin, solid } = env;
    const cellsOf = (Q) => {
      const ex = (Q.cut.plug.exclude || []).map((e) => ({ n: e.n, d: e.d - 0.3, cut: e })), out = []; let i = 0;
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
        if (!solid[i]) continue;
        const p = [origin[0] + (x + 0.5) * vs, origin[1] + (y + 0.5) * vs, origin[2] + (z + 0.5) * vs];
        if (insidePeak(Q, p) && !ex.some((q) => insidePeak(q, p))) out.push(p);
      }
      return out;
    };
    const keep = [];
    for (const P of peakList.sort((a, b) => b.score - a.score)) {
      const sliced = keep.some((Q) => { const cs = Q._cells || (Q._cells = cellsOf(Q)); if (!cs.length) return false; let up = 0; for (const p of cs) if (dot(P.n, p) > P.d) up++; const f = up / cs.length; return Math.min(f, 1 - f) > 0.02; });
      if (!sliced) keep.push(P);
    }
    peakList.length = 0; keep.forEach((k) => { delete k._cells; peakList.push(k); });
  }
  // candidates that cover most of the model's silhouette along their axis are "halves of the body", not parts
  const silhouette = (n) => { const a = [0, 1, 2].find((k) => Math.abs(n[k]) > 0.99); if (a === undefined) return 0; const o = [0, 1, 2].filter((k) => k !== a), dm = [env.nx, env.ny, env.nz], st = [1, env.nx, env.nx * env.ny]; const seen = new Uint8Array(dm[o[0]] * dm[o[1]]); const tot = env.nx * env.ny * env.nz; for (let c = 0; c < tot; c++) if (env.solid[c]) seen[((c / st[o[0]]) | 0) % dm[o[0]] + dm[o[0]] * (((c / st[o[1]]) | 0) % dm[o[1]])] = 1; let k = 0; for (const v of seen) k += v; return k * env.vs * env.vs; };
  for (let i = peakList.length - 1; i >= 0; i--) { const sil = silhouette(peakList[i].n); if (sil && peakList[i].area > 0.6 * sil) peakList.splice(i, 1); }
  const rest = out.concat(keepPlugs).filter((c) => !peakList.some((q) => sameThing(q, c) || dist3(q.centroid, c.centroid) < 0.1 * diag && Math.abs(Math.log((q.volume + 1) / (c.volume + 1))) < 0.5));
  // loose candidates (older detectors) that lie inside a part we already found only repeat it
  for (let i = rest.length - 1; i >= 0; i--) if ((peakList.length >= 2 && rest[i].score < 0.7) || peakList.some((P) => insidePeak(P, rest[i].centroid))) rest.splice(i, 1);
  const all = peakList.sort((a, b) => b.score - a.score).slice(0, 5).concat(rest.sort((a, b) => b.score - a.score)).slice(0, maxCandidates);
  // the search runs on a coarse voxel grid, so a straight plane lands up to a voxel next to the wall: put it exactly on the nearest wall face of the mesh
  const nTri = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9), vtx = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k) * 3;
  const snapPlane = (n0, d) => {
    // wall faces of the mesh that face the same way as the plane (within ~1.8 degrees) and lie within 1.5 voxels of it: the plane goes onto the one with the most area
    const nl = Math.hypot(n0[0], n0[1], n0[2]) || 1, n = [n0[0] / nl, n0[1] / nl, n0[2] / nl], tol = 1.5 * env.vs, bins = new Map();
    for (let t = 0; t < nTri; t++) {
      const i0 = vtx(t, 0), i1 = vtx(t, 1), i2 = vtx(t, 2);
      const ax = pos[i1] - pos[i0], ay = pos[i1 + 1] - pos[i0 + 1], az = pos[i1 + 2] - pos[i0 + 2], bx = pos[i2] - pos[i0], by = pos[i2 + 1] - pos[i0 + 1], bz = pos[i2 + 2] - pos[i0 + 2];
      const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx, ar = Math.hypot(cx, cy, cz); if (!(ar > 1e-12)) continue;
      if (Math.abs((cx * n[0] + cy * n[1] + cz * n[2]) / ar) < 0.9995) continue;
      const px = (pos[i0] + pos[i1] + pos[i2]) / 3, py = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3, pz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
      const dd = n[0] * px + n[1] * py + n[2] * pz; if (Math.abs(dd - d) > tol) continue;
      const key = Math.round(dd * 100); const o = bins.get(key) || bins.set(key, { dd: 0, w: 0 }).get(key); o.dd += dd * ar; o.w += ar;
    }
    let top = 0; for (const o of bins.values()) top = Math.max(top, o.w);
    let best = null; for (const o of bins.values()) { if (o.w < 0.25 * top) continue; const v = o.dd / o.w; if (best === null || Math.abs(v - d) < Math.abs(best - d)) best = v; }
    return best === null ? d : best * nl / nl;
  };
  all.forEach((c, i) => { c.id = i + 1; if (c.cut && c.n) { const d2 = snapPlane(c.n, c.d); c.d = d2; c.cut.d = d2; } });
  return { vox: env, hollow, candidates: all };
}
