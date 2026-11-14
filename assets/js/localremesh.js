/**
 * localremesh.js - rebuilds only the places where a mesh intersects itself (pure typed arrays, runs in a Web Worker or in node).
 *
 * 1. find the intersecting triangles, take every triangle near them as "replace region" (all other triangles stay exactly as they are),
 * 2. voxel-remesh just that part of the model (voxelremesh.js, snapped back onto the original surface),
 * 3. keep the new triangles that sit on the replaced region and sew them to the untouched model with a thin triangle strip,
 * 4. verify: the result must be closed, and the remaining intersections are counted.
 * If the loops cannot be sewn or the result is not closed, ok:false is returned and the input is untouched.
 */
import { findSelfIntersections } from './selfintersect.js?v=2.0.0';
import { voxelRemesh, relaxIntersections } from './voxelremesh.js?v=2.0.0';
import { winding, signedVolume } from './selfrepair.js?v=2.0.0';

const ekey = (a, b) => a * 4294967296 + b;

export function localRemesh(P, I, opts) {
  const h = opts.voxel;
  const T = I.length / 3, V = P.length / 3;
  const prog = (f) => { if (opts.onProgress) opts.onProgress(f); };
  const hit = findSelfIntersections(P, I, { maxPairs: 20000 });
  if (!hit.triangles.length) return { ok: true, unchanged: true, remaining: 0 };
  prog(0.05);

  // ---- region: every triangle with a vertex within rho of a sample point of an intersecting triangle
  const rho = (opts.radius ?? 4) * h;
  const S = [];
  for (const t of hit.triangles) {
    const v = [0, 1, 2].map((k) => I[3 * t + k]);
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3];
      S.push(P[3 * a], P[3 * a + 1], P[3 * a + 2], (P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2);
    }
    S.push((P[3 * v[0]] + P[3 * v[1]] + P[3 * v[2]]) / 3, (P[3 * v[0] + 1] + P[3 * v[1] + 1] + P[3 * v[2] + 1]) / 3, (P[3 * v[0] + 2] + P[3 * v[1] + 2] + P[3 * v[2] + 2]) / 3);
  }
  const grid = new Map();
  const cell = rho;
  const keyOf = (x, y, z) => Math.floor(x / cell) + ',' + Math.floor(y / cell) + ',' + Math.floor(z / cell);
  for (let i = 0; i < S.length; i += 3) { const k = keyOf(S[i], S[i + 1], S[i + 2]); let l = grid.get(k); if (!l) { l = []; grid.set(k, l); } l.push(i); }
  const near = (x, y, z) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell), r2 = rho * rho;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const l = grid.get((cx + a) + ',' + (cy + b) + ',' + (cz + c));
      if (!l) continue;
      for (const i of l) if ((S[i] - x) ** 2 + (S[i + 1] - y) ** 2 + (S[i + 2] - z) ** 2 <= r2) return true;
    }
    return false;
  };
  const vNear = new Uint8Array(V);
  for (let v = 0; v < V; v++) vNear[v] = near(P[3 * v], P[3 * v + 1], P[3 * v + 2]) ? 1 : 0;
  const removed = new Uint8Array(T);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  let nRemoved = 0;
  for (let t = 0; t < T; t++) {
    if (!(vNear[I[3 * t]] || vNear[I[3 * t + 1]] || vNear[I[3 * t + 2]])) continue;
    removed[t] = 1; nRemoved++;
    for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) { const x = P[3 * I[3 * t + j] + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; }
  }
  if (nRemoved > 0.6 * T) return { ok: false, reason: 'regionBig' };
  const pad = 6 * h;
  const box = { mn: mn.map((x) => x - pad), mx: mx.map((x) => x + pad) };
  prog(0.1);

  // ---- voxel-remesh just that box
  const rem = voxelRemesh(P, I, { voxel: h, box, onProgress: (f) => prog(0.1 + 0.6 * f) });
  if (!rem.ok) return { ok: false, reason: rem.reason === 'tooFine' ? 'tooFine' : 'stitch' };
  const RP = rem.positions, RI = rem.indices, src = rem.srcTri;
  if (!src) return { ok: false, reason: 'stitch' };

  // ---- new triangles that sit on the replaced region
  const keepNew = [];
  for (let t = 0; t < RI.length; t += 3) {
    let inside = 0, outside = 0;
    for (let k = 0; k < 3; k++) { const s = src[RI[t + k]]; if (s < 0 || removed[s]) inside++; else outside++; }
    if (!outside && inside) keepNew.push(RI[t], RI[t + 1], RI[t + 2]);
  }
  if (!keepNew.length) return { ok: false, reason: 'stitch' };

  // ---- boundary loops
  const loops = (idx, reverse) => {
    const half = new Map();
    for (let t = 0; t < idx.length; t += 3) for (let k = 0; k < 3; k++) { const a = idx[t + k], b = idx[t + (k + 1) % 3]; half.set(ekey(a, b), [a, b]); }
    const out = new Map();
    for (const [key, [a, b]] of half) {
      if (half.has(ekey(b, a))) continue;
      const from = reverse ? b : a, to = reverse ? a : b;
      if (out.has(from)) return null; // not a simple boundary
      out.set(from, to);
    }
    const seen = new Set(), res = [];
    for (const start of out.keys()) {
      if (seen.has(start)) continue;
      const loop = []; let v = start;
      while (!seen.has(v)) { seen.add(v); loop.push(v); v = out.get(v); if (v === undefined) return null; }
      if (v !== start) return null;
      res.push(loop);
    }
    return res;
  };
  // parts of the old surface that the region cut off and that lie inside the solid (e.g. the buried end of a pin) are dropped with it
  const parent = new Int32Array(T); for (let t = 0; t < T; t++) parent[t] = t;
  const root = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const edgeOwner = new Map();
  for (let t = 0; t < T; t++) {
    if (removed[t]) continue;
    for (let k = 0; k < 3; k++) {
      const a = I[3 * t + k], b = I[3 * t + (k + 1) % 3], key = a < b ? ekey(a, b) : ekey(b, a);
      const o = edgeOwner.get(key);
      if (o === undefined) edgeOwner.set(key, t); else { const x = root(o), y = root(t); if (x !== y) parent[x] = y; }
    }
  }
  edgeOwner.clear();
  const touchesRegion = new Set(), biggest = new Map();
  for (let t = 0; t < T; t++) {
    if (removed[t]) continue;
    const r = root(t);
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz);
    const cur = biggest.get(r);
    if (!cur || len > cur.len) biggest.set(r, { t, len, n: [nx, ny, nz], c: [(P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3] });
    for (let k = 0; k < 3; k++) { const q = I[3 * t + k]; if (vNear[q]) touchesRegion.add(r); }
  }
  // a component belongs to the cut when it has a vertex next to a removed triangle
  const nextToRemoved = new Set();
  for (let t = 0; t < T; t++) if (removed[t]) for (let k = 0; k < 3; k++) nextToRemoved.add(I[3 * t + k]);
  const sgn = signedVolume(P, I) >= 0 ? 1 : -1, eps = 1e-5 * Math.hypot(mn[0] - mx[0], mn[1] - mx[1], mn[2] - mx[2]);
  const dropComp = new Set();
  for (const [r, g] of biggest) {
    let cut = false;
    for (let t = 0; t < T && !cut; t++) { if (removed[t] || root(t) !== r) continue; for (let k = 0; k < 3; k++) if (nextToRemoved.has(I[3 * t + k])) { cut = true; break; } }
    if (!cut || g.len < 1e-300) continue;
    const s = eps / g.len * sgn;
    const w = sgn * winding(P, I, g.c[0] + g.n[0] * s, g.c[1] + g.n[1] * s, g.c[2] + g.n[2] * s);
    if (w >= 0.5) dropComp.add(r);
  }
  const keepOld = [];
  for (let t = 0; t < T; t++) if (!removed[t] && !dropComp.has(root(t))) keepOld.push(I[3 * t], I[3 * t + 1], I[3 * t + 2]);
  const oldLoops = loops(keepOld, false);
  const newLoops = loops(keepNew, true); // reversed so that both run the same way round the hole
  if (!oldLoops || !newLoops || !oldLoops.length || !newLoops.length || newLoops.length < oldLoops.length) return { ok: false, reason: 'stitch' };
  prog(0.8);

  // ---- sew loop pairs with a strip (new vertices get the offset V; hole-fill centres come after them)
  const RN = RP.length / 3, extra = [];
  const px = (v) => (v < V ? [P[3 * v], P[3 * v + 1], P[3 * v + 2]] : v < V + RN ? [RP[3 * (v - V)], RP[3 * (v - V) + 1], RP[3 * (v - V) + 2]] : extra[v - V - RN]);
  const d2 = (a, b) => { const A = px(a), B = px(b); return (A[0] - B[0]) ** 2 + (A[1] - B[1]) ** 2 + (A[2] - B[2]) ** 2; };
  // cost of pairing two loops: mean distance from the old loop's vertices to the closest vertex of the new loop
  const cost = (A, B) => { let sum = 0; for (const a of A) { let m = Infinity; for (const b of B) { const d = d2(a, b + V); if (d < m) m = d; } sum += Math.sqrt(m); } return sum / A.length; };
  const pairs = [];
  oldLoops.forEach((A, i) => newLoops.forEach((B, j) => pairs.push({ i, j, c: cost(A, B) })));
  pairs.sort((x, y) => x.c - y.c);
  const usedOld = new Set(), usedNew = new Set(), match = [];
  for (const p of pairs) { if (usedOld.has(p.i) || usedNew.has(p.j)) continue; usedOld.add(p.i); usedNew.add(p.j); match.push(p); }
  if (match.length !== oldLoops.length) return { ok: false, reason: 'stitch' };
  // The new loop is laid onto the old loop: its vertices move onto the old boundary edges (the old corners become shared vertices), and the old
  // triangles along the boundary are split at those points. Both sides then meet vertex to vertex, no strip is needed.
  const strip = [];
  const oldTris = []; for (let t = 0; t < keepOld.length; t += 3) oldTris.push([keepOld[t], keepOld[t + 1], keepOld[t + 2]]);
  const triOfEdge = new Map(); oldTris.forEach((tr, t) => { for (let k = 0; k < 3; k++) triOfEdge.set(ekey(tr[k], tr[(k + 1) % 3]), t); });
  const splits = new Map(); // old triangle -> Map(edge index -> [point ids in edge direction])
  const moved = new Map();  // new vertex id -> [x,y,z] or old vertex id it merges into
  const mergeInto = new Map();
  for (const { i: oi, j: nj } of match) {
    const A = oldLoops[oi], n = A.length;
    let B = newLoops[nj].slice(); // reversed R direction = same way round as A
    const m = B.length;
    if (n * 2 > m) { // old loop about as fine as the new one: a thin strip between the two is enough
      let Bv = B.map((v) => v + V), s0 = 0, sd = Infinity;
      Bv.forEach((v, jj) => { const d = d2(A[0], v); if (d < sd) { sd = d; s0 = jj; } });
      Bv = Bv.slice(s0).concat(Bv.slice(0, s0));
      let i = 0, jj = 0;
      while (i < n || jj < m) {
        const a = A[i % n], a1 = A[(i + 1) % n], b = Bv[jj % m], b1 = Bv[(jj + 1) % m];
        if (jj >= m || (i < n && d2(a1, b) <= d2(a, b1))) { strip.push(a1, a, b); i++; } else { strip.push(b, b1, a); jj++; }
      }
      continue;
    }
    const pa = A.map((v) => px(v));
    const proj = B.map((v) => {
      const q = px(v + V); let best = Infinity, sv = 0;
      for (let e = 0; e < n; e++) {
        const a = pa[e], b = pa[(e + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l2 = dx * dx + dy * dy + dz * dz || 1e-300;
        const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy + (q[2] - a[2]) * dz) / l2));
        const d = (a[0] + dx * t - q[0]) ** 2 + (a[1] + dy * t - q[1]) ** 2 + (a[2] + dz * t - q[2]) ** 2;
        if (d < best) { best = d; sv = e + t; }
      }
      return sv;
    });
    // corner k is taken by the new vertex that lies closest to it; that vertex starts the loop at corner 0
    const corner = new Array(n).fill(-1), taken = new Set();
    for (let k = 0; k < n; k++) {
      let bj = -1, bd = Infinity;
      for (let jj = 0; jj < m; jj++) { const d = Math.min(Math.abs(proj[jj] - k), n - Math.abs(proj[jj] - k)); if (d < bd) { bd = d; bj = jj; } }
      if (bj < 0 || taken.has(bj)) return { ok: false, reason: 'stitch' };
      taken.add(bj); corner[k] = bj;
    }
    const start = corner[0];
    const rel = B.map((_, jj) => { const jr = (start + jj) % m; let sv = proj[jr] - proj[start]; if (sv < 0) sv += n; return { v: B[jr], s: sv, idx: jr }; });
    // corners must follow each other in loop order; everything between two corners lies on the edge between them
    for (let k = 1; k < n; k++) { const r = rel.find((x) => x.idx === corner[k]); if (!r) return { ok: false, reason: 'stitch' }; r.s = k; r.corner = k; }
    rel[0].s = 0; rel[0].corner = 0;
    let kc = 0, runS = 0;
    for (let q = 0; q < rel.length; q++) {
      const r = rel[q];
      if (r.corner !== undefined) { if (r.corner !== (kc === 0 && q === 0 ? 0 : kc + 1)) return { ok: false, reason: 'stitch' }; kc = r.corner; runS = kc; continue; }
      r.s = Math.max(kc, Math.min(kc + 1, Math.max(r.s, runS)));
      runS = r.s;
    }
    if (kc !== n - 1) return { ok: false, reason: 'stitch' };
    const perEdge = Array.from({ length: n }, () => []), lastT = new Array(n).fill(-1);
    for (const r of rel) {
      if (r.corner !== undefined) { mergeInto.set(r.v, A[r.corner]); continue; }
      const e = Math.min(n - 1, Math.floor(r.s)), t = r.s - e;
      if (t <= 1e-4) { mergeInto.set(r.v, A[e]); continue; }
      if (t >= 1 - 1e-4) { mergeInto.set(r.v, A[(e + 1) % n]); continue; }
      const last = perEdge[e][perEdge[e].length - 1];
      if (last !== undefined && t - lastT[e] < 1e-4) { mergeInto.set(r.v, last + V); continue; } // same place as the previous point
      lastT[e] = t;
      const a = pa[e], b = pa[(e + 1) % n];
      moved.set(r.v, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      perEdge[e].push(r.v);
    }
    for (let e = 0; e < n; e++) {
      if (!perEdge[e].length) continue;
      const t = triOfEdge.get(ekey(A[e], A[(e + 1) % n]));
      if (t === undefined) return { ok: false, reason: 'stitch' };
      let sp = splits.get(t); if (!sp) { sp = new Map(); splits.set(t, sp); }
      sp.set(ekey(A[e], A[(e + 1) % n]), perEdge[e].map((v) => v + V));
    }
  }
  const newId = (v) => (v >= V && v < V + RN && mergeInto.has(v - V) ? mergeInto.get(v - V) : v);
  const posOf = (v) => (v >= V && v < V + RN && moved.has(v - V) ? moved.get(v - V) : px(v));
  // split the old triangles that carry new points on their edges (ear clipping of the outline, 2D in the triangle plane)
  const keepOld2 = [];
  oldTris.forEach((tr, t) => {
    const sp = splits.get(t);
    if (!sp) { keepOld2.push(tr[0], tr[1], tr[2]); return; }
    const outline = [];
    for (let k = 0; k < 3; k++) { outline.push(tr[k]); const pts = sp.get(ekey(tr[k], tr[(k + 1) % 3])); if (pts) outline.push(...pts); }
    const q = (v) => (v < V ? px(v) : posOf(v));
    const a = q(tr[0]), b = q(tr[1]), c = q(tr[2]);
    const nrm = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
    const ax = Math.abs(nrm[0]) >= Math.abs(nrm[1]) && Math.abs(nrm[0]) >= Math.abs(nrm[2]) ? 0 : Math.abs(nrm[1]) >= Math.abs(nrm[2]) ? 1 : 2;
    const u = (ax + 1) % 3, w = (ax + 2) % 3, sg = nrm[ax] >= 0 ? 1 : -1;
    const uv = (v) => { const r = q(v); return [r[u], sg * r[w]]; };
    const orient = (x, y, z) => { const X = uv(x), Y = uv(y), Z = uv(z); return (Y[0] - X[0]) * (Z[1] - X[1]) - (Y[1] - X[1]) * (Z[0] - X[0]); };
    const area = Math.abs(nrm[ax]), tol = 1e-12 * area;
    const poly = outline.slice();
    let guard = 0;
    while (poly.length > 3 && guard++ < 1000) {
      // take the best-shaped ear (closest to equilateral) so that the split does not produce long needles
      let bestI = -1, bestQ = -1;
      for (let i2 = 0; i2 < poly.length; i2++) {
        const p0 = poly[(i2 + poly.length - 1) % poly.length], c0 = poly[i2], n0 = poly[(i2 + 1) % poly.length];
        const ar = orient(p0, c0, n0);
        if (ar <= tol) continue;
        let inside = false;
        for (const o of poly) { if (o === p0 || o === c0 || o === n0) continue; if (orient(p0, c0, o) >= -tol && orient(c0, n0, o) >= -tol && orient(n0, p0, o) >= -tol) { inside = true; break; } }
        if (inside) continue;
        const A0 = q(p0), B0 = q(c0), C0 = q(n0);
        const l2 = (X, Y) => (X[0] - Y[0]) ** 2 + (X[1] - Y[1]) ** 2 + (X[2] - Y[2]) ** 2;
        const quality = ar / (l2(A0, B0) + l2(B0, C0) + l2(C0, A0));
        if (quality > bestQ) { bestQ = quality; bestI = i2; }
      }
      if (bestI < 0) { poly.length = 0; keepOld2.push(-1, -1, -1); break; }
      const p0 = poly[(bestI + poly.length - 1) % poly.length], c0 = poly[bestI], n0 = poly[(bestI + 1) % poly.length];
      keepOld2.push(p0, c0, n0); poly.splice(bestI, 1);
    }
    if (poly.length === 3) keepOld2.push(poly[0], poly[1], poly[2]);
  });
  if (keepOld2.includes(-1)) return { ok: false, reason: 'stitch' };
  keepOld.length = 0; for (const v of keepOld2) keepOld.push(v);
  for (let i2 = 0; i2 < keepNew.length; i2++) keepNew[i2] = newId(keepNew[i2] + V) ;
  // small holes inside the new part (no old loop next to them): close with a fan
  for (let j = 0; j < newLoops.length; j++) {
    if (usedNew.has(j)) continue;
    const B = newLoops[j].map((v) => v + V);
    if (B.length > 64) return { ok: false, reason: 'stitch' };
    const c = [0, 0, 0];
    for (const v of B) { const q = px(v); c[0] += q[0]; c[1] += q[1]; c[2] += q[2]; }
    extra.push(c.map((x) => x / B.length));
    const cid = V + RN + extra.length - 1;
    for (let k = 0; k < B.length; k++) strip.push(B[k], B[(k + 1) % B.length], cid);
  }

  // ---- assemble and verify
  const all = [];
  for (let i = 0; i < keepOld.length; i++) all.push(keepOld[i]);
  for (let i = 0; i < keepNew.length; i++) all.push(keepNew[i]);
  for (let i = 0; i < strip.length; i++) all.push(strip[i]);
  const remap = new Map(), outP = [], outI = [];
  for (const v of all) {
    let r = remap.get(v);
    if (r === undefined) { const q = posOf(v); r = outP.length / 3; remap.set(v, r); outP.push(q[0], q[1], q[2]); }
    outI.push(r);
  }
  const fin = [];
  for (let t = 0; t < outI.length; t += 3) if (outI[t] !== outI[t + 1] && outI[t + 1] !== outI[t + 2] && outI[t] !== outI[t + 2]) fin.push(outI[t], outI[t + 1], outI[t + 2]);
  const dir = new Map();
  for (let t = 0; t < fin.length; t += 3) for (let k = 0; k < 3; k++) { const key = ekey(fin[t + k], fin[t + (k + 1) % 3]); dir.set(key, (dir.get(key) || 0) + 1); }
  for (const [key, c] of dir) {
    const a = Math.floor(key / 4294967296), b = key - a * 4294967296;
    if (c !== 1 || dir.get(ekey(b, a)) !== 1) return { ok: false, reason: 'notClosed' };
  }
  const positions = Float32Array.from(outP), indices = Uint32Array.from(fin);
  // the untouched model and the points on its boundary stay exactly where they are; only the new surface may give way
  const frozen = new Uint8Array(outP.length / 3);
  for (const [v, r] of remap) if (v < V || (v >= V && v < V + RN && moved.has(v - V))) frozen[r] = 1;
  denoisePatch(positions, indices, frozen, 0.15 * h);
  const remaining = relaxIntersections(positions, indices, frozen, 40, 4 * h); // the seam can leave a few folded triangles: smooth only those places
  prog(1);
  return { ok: true, positions, indices, remaining, replaced: nRemoved, total: T };
}

/**
 * Removes the faint voxel-grid zigzag from the new surface (guided normal filtering): every face is pulled towards the normal of its
 * similar neighbours, so flat and gently curved areas become smooth while real edges (> ~25 deg) stay sharp.
 * Only free vertices move, and none further than maxMove from where the snap put them, so the shape stays within the tolerance.
 */
function denoisePatch(P, I, frozen, maxMove) {
  const V = P.length / 3, T = I.length / 3;
  const P0 = Float32Array.from(P);
  const vf = Array.from({ length: V }, () => []);
  const edge = new Map();
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) {
    vf[I[3 * t + k]].push(t);
    const a = I[3 * t + k], b = I[3 * t + (k + 1) % 3], key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
    const l = edge.get(key); if (l) l.push(t); else edge.set(key, [t]);
  }
  const nb = Array.from({ length: T }, () => []);
  for (const l of edge.values()) if (l.length === 2) { nb[l[0]].push(l[1]); nb[l[1]].push(l[0]); }
  // two-ring neighbourhood so that the filter sees enough faces on both sides of the zigzag
  const ring2 = nb.map((l, f) => { const s = new Set(l); for (const g of l) for (const h2 of nb[g]) s.add(h2); s.delete(f); return [...s]; });
  const N = new Float64Array(T * 3), A = new Float64Array(T), C = new Float64Array(T * 3), M = new Float64Array(T * 3);
  const faces = () => {
    for (let t = 0; t < T; t++) {
      const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z);
      A[t] = l / 2; N[3 * t] = l > 1e-18 ? x / l : 0; N[3 * t + 1] = l > 1e-18 ? y / l : 0; N[3 * t + 2] = l > 1e-18 ? z / l : 0;
      for (let k = 0; k < 3; k++) C[3 * t + k] = (P[a + k] + P[b + k] + P[c + k]) / 3;
    }
  };
  const thr = Math.cos(25 * Math.PI / 180);
  for (let outer = 0; outer < 8; outer++) {
    faces();
    for (let f = 0; f < T; f++) {
      let x = A[f] * N[3 * f], y = A[f] * N[3 * f + 1], z = A[f] * N[3 * f + 2];
      for (const g of ring2[f]) {
        const d = N[3 * f] * N[3 * g] + N[3 * f + 1] * N[3 * g + 1] + N[3 * f + 2] * N[3 * g + 2] - thr;
        if (d <= 0) continue;
        const w = A[g] * d * d; x += w * N[3 * g]; y += w * N[3 * g + 1]; z += w * N[3 * g + 2];
      }
      const l = Math.hypot(x, y, z) || 1; M[3 * f] = x / l; M[3 * f + 1] = y / l; M[3 * f + 2] = z / l;
    }
    for (let inner = 0; inner < 3; inner++) {
      if (inner) faces();
      for (let v = 0; v < V; v++) {
        if (frozen[v] || !vf[v].length) continue;
        let dx = 0, dy = 0, dz = 0;
        for (const f of vf[v]) {
          const mx = M[3 * f], my = M[3 * f + 1], mz = M[3 * f + 2];
          const s = mx * (C[3 * f] - P[3 * v]) + my * (C[3 * f + 1] - P[3 * v + 1]) + mz * (C[3 * f + 2] - P[3 * v + 2]);
          dx += mx * s; dy += my * s; dz += mz * s;
        }
        const n = vf[v].length;
        let nx = P[3 * v] + dx / n, ny = P[3 * v + 1] + dy / n, nz = P[3 * v + 2] + dz / n;
        const ox = nx - P0[3 * v], oy = ny - P0[3 * v + 1], oz = nz - P0[3 * v + 2], ol = Math.hypot(ox, oy, oz);
        if (ol > maxMove) { const k = maxMove / ol; nx = P0[3 * v] + ox * k; ny = P0[3 * v + 1] + oy * k; nz = P0[3 * v + 2] + oz * k; }
        P[3 * v] = nx; P[3 * v + 1] = ny; P[3 * v + 2] = nz;
      }
    }
  }
}
