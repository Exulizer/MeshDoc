/**
 * voxelremesh.js - rebuilds a mesh from a voxel grid (pure typed arrays, runs in a Web Worker or in node).
 *
 * The solid is sampled along z rays (2 x 2 rays per voxel column, exact z coverage per voxel). Signed crossings are summed, so a
 * voxel counts as inside when the winding number is above zero: self-intersections and overlapping shells simply merge (union).
 * The surface is then extracted with naive Surface Nets at coverage 0.5 (smooth, watertight, sub-voxel placement).
 * The result is always clean, but it is a new mesh: sharp edges and fine details are rounded by about one voxel.
 * The mesh must have consistently oriented normals; the sign of its volume decides which side is inside.
 */
import { findSelfIntersections } from './selfintersect.js?v=2.0.0';
import { weldMesh } from './weld.js?v=2.0.0';

export const REMESH_MAX_CELLS = 36e6;

/** Cell counts for a voxel size, without allocating anything. */
export function voxelGrid(mn, mx, h) {
  const n = [0, 1, 2].map((k) => Math.max(1, Math.ceil((mx[k] - mn[k]) / h)) + 4);
  return { nx: n[0], ny: n[1], nz: n[2], cells: n[0] * n[1] * n[2] };
}

/** Voxel size that gives roughly `target` cells, rounded to 0.05 mm (never below 0.05). */
export function suggestVoxel(mn, mx, target = 6e6) {
  const vol = Math.max(1e-9, (mx[0] - mn[0]) * (mx[1] - mn[1]) * (mx[2] - mn[2]));
  const h = Math.cbrt(vol / target);
  return Math.max(0.05, Math.round(h / 0.05) * 0.05);
}

// Cells whose inside (or outside) corners fall apart into several pieces would melt two sheets into one vertex (non-manifold result).
// For every such mask: which corners to flip so that both sides are connected again (the smallest piece changes sides).
const CUBE_EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const FLIP = (() => {
  const out = new Array(256).fill(0);
  for (let mask = 1; mask < 255; mask++) {
    const comp = new Array(8).fill(-1); let n = 0; const sizes = [];
    for (let c = 0; c < 8; c++) {
      if (comp[c] >= 0) continue;
      const side = (mask >> c) & 1, stack = [c]; comp[c] = n; let size = 0;
      while (stack.length) {
        const u = stack.pop(); size++;
        for (const [a, b] of CUBE_EDGES) { const v = a === u ? b : b === u ? a : -1; if (v >= 0 && comp[v] < 0 && ((mask >> v) & 1) === side) { comp[v] = n; stack.push(v); } }
      }
      sizes.push({ id: n, size, side }); n++;
    }
    if (n <= 2) continue;
    sizes.sort((x, y) => y.size - x.size || y.side - x.side);
    let flip = 0;
    for (let c = 0; c < 8; c++) { const keep = sizes[0].id === comp[c] || (sizes[1].side !== sizes[0].side && sizes[1].id === comp[c]); if (!keep) flip |= 1 << c; }
    out[mask] = flip;
  }
  return out;
})();

function volumeSign(P, I) {
  let v = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v >= 0 ? 1 : -1;
}

/**
 * @param {Float32Array} P positions
 * @param {Uint32Array} I indices
 * @param {{voxel:number, maxCells?:number, onProgress?:(f:number)=>void}} opts
 * @returns {{ok:boolean, reason?:string, positions?:Float32Array, indices?:Uint32Array, voxel?:number, cells?:number, volume?:number}}
 */
export function voxelRemesh(P, I, opts) {
  const h = opts.voxel;
  const T = I.length / 3, V = P.length / 3;
  if (!T || !(h > 0)) return { ok: false, reason: 'empty' };
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < V; i++) for (let k = 0; k < 3; k++) { const x = P[3 * i + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; }
  if (opts.box) { mn = opts.box.mn.slice(); mx = opts.box.mx.slice(); } // only this part is rebuilt, the surface is left open at its border
  const g = voxelGrid(mn, mx, h);
  const { nx, ny, nz } = g;
  if (g.cells > (opts.maxCells ?? REMESH_MAX_CELLS)) return { ok: false, reason: 'tooFine', cells: g.cells };
  const sgn = volumeSign(P, I);
  const ox = mn[0] - 2 * h, oy = mn[1] - 2 * h, oz = mn[2] - 2 * h;
  const prog = (f) => { if (opts.onProgress) opts.onProgress(f); };

  // ---- crossings per sub-column (2 x 2 per voxel column), compressed rows
  const sx = nx * 2, sy = ny * 2, hs = h / 2;
  const jx = 1e-7 * h, jy = 1.3e-7 * h; // keeps rays off shared triangle edges
  const count = new Int32Array(sx * sy + 1);
  const tri = new Float64Array(T * 9);
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) tri[9 * t + 3 * k + j] = P[3 * I[3 * t + k] + j];
  const eachColumn = (t, fn) => {
    const o = 9 * t;
    const x0 = tri[o], y0 = tri[o + 1], z0 = tri[o + 2], x1 = tri[o + 3], y1 = tri[o + 4], z1 = tri[o + 5], x2 = tri[o + 6], y2 = tri[o + 7], z2 = tri[o + 8];
    const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(det) < 1e-18) return;
    const minx = Math.min(x0, x1, x2), maxx = Math.max(x0, x1, x2), miny = Math.min(y0, y1, y2), maxy = Math.max(y0, y1, y2);
    const i0 = Math.max(0, Math.ceil((minx - ox) / hs - 0.5 - 1e-3)), i1 = Math.min(sx - 1, Math.floor((maxx - ox) / hs - 0.5 + 1e-3));
    const j0 = Math.max(0, Math.ceil((miny - oy) / hs - 0.5 - 1e-3)), j1 = Math.min(sy - 1, Math.floor((maxy - oy) / hs - 0.5 + 1e-3));
    const dir = (det > 0 ? 1 : -1) * sgn; // +1 = the ray (going +z) leaves the solid here; det>0 means the normal points +z
    for (let j = j0; j <= j1; j++) {
      const y = oy + (j + 0.5) * hs + jy;
      for (let i = i0; i <= i1; i++) {
        const x = ox + (i + 0.5) * hs + jx;
        const w1 = ((x - x0) * (y2 - y0) - (x2 - x0) * (y - y0)) / det;
        const w2 = ((x1 - x0) * (y - y0) - (x - x0) * (y1 - y0)) / det;
        if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
        fn(j * sx + i, z0 + w1 * (z1 - z0) + w2 * (z2 - z0), dir);
      }
    }
  };
  for (let t = 0; t < T; t++) eachColumn(t, (c) => { count[c + 1]++; });
  for (let c = 0; c < sx * sy; c++) count[c + 1] += count[c];
  const total = count[sx * sy];
  const zs = new Float32Array(total), ds = new Int8Array(total), fill = new Int32Array(sx * sy);
  for (let t = 0; t < T; t++) {
    eachColumn(t, (c, z, d) => { const p = count[c] + fill[c]++; zs[p] = z; ds[p] = d; });
    if ((t & 8191) === 0) prog(0.2 * t / T);
  }

  // ---- coverage field (fraction of each voxel that is inside, averaged over its 4 rays)
  const field = new Float32Array(g.cells);
  const slab = nx * ny;
  const order = [];
  for (let c = 0; c < sx * sy; c++) {
    const a = count[c], b = count[c + 1];
    if (b - a < 2) continue;
    order.length = 0;
    for (let p = a; p < b; p++) order.push(p);
    order.sort((p, q) => zs[p] - zs[q]);
    const ix = (c % sx) >> 1, iy = Math.floor(c / sx) >> 1, base = iy * nx + ix;
    let w = 0, start = 0;
    for (const p of order) {
      // dir -1 enters the solid (winding goes up), +1 leaves it
      const was = w > 0;
      w -= ds[p];
      const now = w > 0;
      if (!was && now) start = zs[p];
      else if (was && !now) {
        const z0 = (start - oz) / h, z1 = (zs[p] - oz) / h;
        const k0 = Math.max(0, Math.floor(z0)), k1 = Math.min(nz - 1, Math.floor(z1));
        for (let k = k0; k <= k1; k++) {
          const cov = Math.min(z1, k + 1) - Math.max(z0, k);
          if (cov > 0) field[k * slab + base] += 0.25 * cov;
        }
      }
    }
    if ((c & 16383) === 0) prog(0.2 + 0.3 * c / (sx * sy));
  }
  prog(0.5);

  // ---- make every cell a single sheet (otherwise surface nets can output edges shared by four faces)
  const cornerOff = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  for (let pass = 0; pass < 12; pass++) {
    let changed = 0;
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const b0 = k * slab + j * nx + i;
      let mask = 0;
      for (let c = 0; c < 8; c++) { const o = cornerOff[c]; if (field[b0 + o[2] * slab + o[1] * nx + o[0]] >= 0.5) mask |= 1 << c; }
      const fl = FLIP[mask];
      if (!fl) continue;
      for (let c = 0; c < 8; c++) if ((fl >> c) & 1) { const o = cornerOff[c]; const at = b0 + o[2] * slab + o[1] * nx + o[0]; field[at] = ((mask >> c) & 1) ? 0.4999 : 0.5; }
      changed++;
    }
    if (!changed) break;
  }
  prog(0.55);

  // ---- surface nets at coverage 0.5
  const dx = nx - 1, dy = ny - 1, dz = nz - 1;
  const vid = new Int32Array(dx * dy * dz).fill(-1);
  const verts = [];
  const f = (i, j, k) => field[k * slab + j * nx + i];
  const edges = CUBE_EDGES;
  const val = new Float64Array(8);
  for (let k = 0; k < dz; k++) {
    for (let j = 0; j < dy; j++) for (let i = 0; i < dx; i++) {
      let mask = 0;
      for (let c = 0; c < 8; c++) { const o = cornerOff[c]; const v = f(i + o[0], j + o[1], k + o[2]); val[c] = v - 0.5; if (v >= 0.5) mask |= 1 << c; }
      if (mask === 0 || mask === 255) continue;
      let sxp = 0, syp = 0, szp = 0, n = 0;
      for (const [a, b] of edges) {
        const va = val[a], vb = val[b];
        if ((va >= 0) === (vb >= 0)) continue;
        const s = va / (va - vb), A = cornerOff[a], B = cornerOff[b];
        sxp += A[0] + (B[0] - A[0]) * s; syp += A[1] + (B[1] - A[1]) * s; szp += A[2] + (B[2] - A[2]) * s; n++;
      }
      vid[(k * dy + j) * dx + i] = verts.length / 3;
      verts.push(ox + (i + 0.5 + sxp / n) * h, oy + (j + 0.5 + syp / n) * h, oz + (k + 0.5 + szp / n) * h);
    }
    if ((k & 15) === 0) prog(0.5 + 0.4 * k / dz);
  }
  const idx = [];
  const D = [dx, dy, dz];
  const cell = (i, j, k) => vid[(k * dy + j) * dx + i];
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const here = f(i, j, k) >= 0.5;
    for (let a = 0; a < 3; a++) {
      const ni = i + (a === 0), nj = j + (a === 1), nk = k + (a === 2);
      if (ni >= nx || nj >= ny || nk >= nz) continue;
      const there = f(ni, nj, nk) >= 0.5;
      if (here === there) continue;
      const b = (a + 1) % 3, c = (a + 2) % 3;
      const at = (ob, oc) => { const p = [i, j, k]; p[b] += ob; p[c] += oc; return cell(p[0], p[1], p[2]); };
      const q = [at(-1, -1), at(0, -1), at(0, 0), at(-1, 0)];
      if (q.some((x) => x < 0)) continue;
      // split along the shorter diagonal: keeps thin sheets from folding through their neighbours
      const d = (m, n) => (verts[3 * m] - verts[3 * n]) ** 2 + (verts[3 * m + 1] - verts[3 * n + 1]) ** 2 + (verts[3 * m + 2] - verts[3 * n + 2]) ** 2;
      const alt = d(q[1], q[3]) < d(q[0], q[2]);
      const quad = alt ? [q[1], q[2], q[3], q[1], q[3], q[0]] : [q[0], q[1], q[2], q[0], q[2], q[3]];
      if (here) idx.push(...quad); else idx.push(quad[0], quad[2], quad[1], quad[3], quad[5], quad[4]);
    }
  }
  void D;
  // surface nets can leave vertices a hair apart: weld them like every later check does, then no step sees a different mesh
  const welded = weldMesh(Float32Array.from(verts), Uint32Array.from(idx), 1e-4);
  const positions = welded.positions, indices = welded.indices;
  if (!indices.length) return { ok: false, reason: 'empty' };
  // the voxel staircase is gone from the surface again: pull every vertex back onto the original surface where that is close and faces the same way
  let snapped = 0, srcTri = null;
  if (opts.snap !== false) {
    let sn = snapToSource(positions, indices, P, I, h, sgn);
    for (let round = 0; round < 2; round++) { tangentialSmooth(positions, indices); sn = snapToSource(positions, indices, P, I, h, sgn); } // evens out zigzags along creases
    snapped = sn.share; srcTri = sn.src;
  }
  // very thin sheets (about one voxel) can leave a few folded triangles: smooth just those places until none is left
  const relaxed = opts.box ? 0 : relaxIntersections(positions, indices); // a partial rebuild is relaxed by the caller after it is sewn in
  // volume of the result (mm^3)
  let vol = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2];
    vol += positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]) - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c]) + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c]);
  }
  prog(1);
  return { ok: true, positions, indices, voxel: h, cells: g.cells, volume: Math.abs(vol / 6), remaining: relaxed, snapped, srcTri };
}

/**
 * Moves the vertices of intersecting triangles (and their neighbours) toward the average of their neighbours until the search finds
 * nothing, at most 12 rounds. Changes positions in place, returns the number of triangles that still intersect.
 */
export function relaxIntersections(P, I, frozen = null, rounds = 12, nearRadius = 0) {
  const V = P.length / 3, T = I.length / 3;
  let hit = findSelfIntersections(P, I, { maxPairs: 2000 });
  if (!hit.triangles.length) return 0;
  const start = new Int32Array(V + 1);
  for (let i = 0; i < I.length; i++) start[I[i] + 1]++;
  for (let v = 0; v < V; v++) start[v + 1] += start[v];
  const fillAt = new Int32Array(V), tris = new Int32Array(I.length);
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) { const v = I[3 * t + k]; tris[start[v] + fillAt[v]++] = t; }
  let hits = Array.from(hit.triangles);
  let nearIdx = null, nearRad = 0;
  for (let round = 0; round < rounds && hits.length; round++) {
    const move = new Set();
    for (const t of hits) for (let k = 0; k < 3; k++) {
      const v = I[3 * t + k]; move.add(v);
      for (let a = start[v]; a < start[v + 1]; a++) { const u = tris[a]; for (let j = 0; j < 3; j++) move.add(I[3 * u + j]); }
    }
    const next = new Map();
    for (const v of move) {
      if (frozen && frozen[v]) continue;
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (let a = start[v]; a < start[v + 1]; a++) { const u = tris[a]; for (let j = 0; j < 3; j++) { const w = I[3 * u + j]; if (w === v) continue; sx += P[3 * w]; sy += P[3 * w + 1]; sz += P[3 * w + 2]; n++; } }
      if (n) next.set(v, [P[3 * v] * 0.5 + 0.5 * sx / n, P[3 * v + 1] * 0.5 + 0.5 * sy / n, P[3 * v + 2] * 0.5 + 0.5 * sz / n]);
    }
    for (const [v, q] of next) { P[3 * v] = q[0]; P[3 * v + 1] = q[1]; P[3 * v + 2] = q[2]; }
    if (!nearIdx) { nearRad = nearRadius || moveRadius(P, I, hits); nearIdx = triangleIndex(P, I, nearRad); }
    hits = nearbyHits(P, I, hits, nearRad, nearIdx);
  }
  return hits.length; // the last search covered every place that was moved
}

function moveRadius(P, I, hits) {
  let m = 0;
  for (const t of hits) for (let k = 0; k < 3; k++) { const a = 3 * I[3 * t + k], b = 3 * I[3 * t + (k + 1) % 3]; m = Math.max(m, Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2])); }
  return Math.max(1e-6, 3 * m);
}

/** Re-runs the search only on the triangles close to the previous hits (cheap), returns the triangle numbers of the whole mesh that still intersect. */
function nearbyHits(P, I, hits, radius, index) {
  const grid = new Set();
  const cellOfV = (v) => Math.floor(P[3 * v] / radius) + ',' + Math.floor(P[3 * v + 1] / radius) + ',' + Math.floor(P[3 * v + 2] / radius);
  for (const t of hits) for (let k = 0; k < 3; k++) grid.add(cellOfV(I[3 * t + k]));
  // triangles are looked up through a spatial index of the whole mesh that is built once per radius
  const pickSet = new Set();
  const cx = new Set();
  for (const key of grid) { const [x, y, z] = key.split(',').map(Number); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) cx.add((x + a) + ',' + (y + b) + ',' + (z + c)); }
  for (const key of cx) { const l = index.get(key); if (l) for (const t of l) pickSet.add(t); }
  const pick = Array.from(pickSet);
  const map = new Map(), sp = [], si = new Uint32Array(pick.length * 3);
  pick.forEach((t, n) => { for (let k = 0; k < 3; k++) { const v = I[3 * t + k]; let m = map.get(v); if (m === undefined) { m = sp.length / 3; map.set(v, m); sp.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); } si[3 * n + k] = m; } });
  const r = findSelfIntersections(Float32Array.from(sp), si, { maxPairs: 2000 });
  return Array.from(r.triangles, (n) => pick[n]);
}

/** Cell -> triangles (by vertex), used by nearbyHits. Positions move slowly, so the index stays good for a few rounds. */
function triangleIndex(P, I, radius) {
  const index = new Map();
  for (let t = 0; t < I.length / 3; t++) for (let k = 0; k < 3; k++) {
    const v = I[3 * t + k], key = Math.floor(P[3 * v] / radius) + ',' + Math.floor(P[3 * v + 1] / radius) + ',' + Math.floor(P[3 * v + 2] / radius);
    let l = index.get(key); if (!l) { l = []; index.set(key, l); } if (l[l.length - 1] !== t) l.push(t);
  }
  return index;
}

/**
 * Moves each vertex of the new mesh (positions, in place) to the closest point of the source mesh when that point is within one voxel and the
 * source surface faces the same way (so inner surfaces of overlapping parts do not pull vertices inward). Where several distinct source planes
 * are close (a crease), the vertex goes onto their common line instead. Returns the share of vertices moved and, per vertex, the source triangle.
 */
const CREASE_R2 = 0.4, CREASE_M2 = 0.5;
function snapToSource(P, I, SP, SI, h, sgn) {
  const V = P.length / 3, ST = SI.length / 3;
  const src = new Int32Array(V).fill(-1);
  if (!V || !ST) return { share: 0, src };
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < SP.length; i++) { const k = i % 3; if (SP[i] < mn[k]) mn[k] = SP[i]; if (SP[i] > mx[k]) mx[k] = SP[i]; }
  const cs = 2 * h, o = mn.map((x) => x - 2 * h);
  const n = [0, 1, 2].map((k) => Math.ceil((mx[k] - mn[k]) / cs) + 5);
  const cellOf = (x, k) => Math.max(0, Math.min(n[k] - 1, Math.floor((x - o[k]) / cs)));
  const count = new Int32Array(n[0] * n[1] * n[2] + 1);
  const range = new Int32Array(ST * 6);
  for (let t = 0; t < ST; t++) {
    for (let k = 0; k < 3; k++) {
      let a = Infinity, b = -Infinity;
      for (let j = 0; j < 3; j++) { const x = SP[3 * SI[3 * t + j] + k]; if (x < a) a = x; if (x > b) b = x; }
      range[6 * t + k] = cellOf(a, k); range[6 * t + 3 + k] = cellOf(b, k);
    }
    for (let z = range[6 * t + 2]; z <= range[6 * t + 5]; z++) for (let y = range[6 * t + 1]; y <= range[6 * t + 4]; y++) for (let x = range[6 * t]; x <= range[6 * t + 3]; x++) count[(z * n[1] + y) * n[0] + x + 1]++;
  }
  for (let c = 0; c < count.length - 1; c++) count[c + 1] += count[c];
  const list = new Int32Array(count[count.length - 1]), fill = new Int32Array(count.length - 1);
  for (let t = 0; t < ST; t++) for (let z = range[6 * t + 2]; z <= range[6 * t + 5]; z++) for (let y = range[6 * t + 1]; y <= range[6 * t + 4]; y++) for (let x = range[6 * t]; x <= range[6 * t + 3]; x++) {
    const c = (z * n[1] + y) * n[0] + x; list[count[c] + fill[c]++] = t;
  }
  // vertex normals of the new mesh (area weighted)
  const N = new Float64Array(V * 3);
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const q of [a, b, c]) { N[q] += nx; N[q + 1] += ny; N[q + 2] += nz; }
  }
  const stamp = new Int32Array(ST).fill(-1);
  const out = new Float32Array(P.length);
  out.set(P);
  let moved = 0;
  const maxD2 = h * h;
  for (let v = 0; v < V; v++) {
    const px = P[3 * v], py = P[3 * v + 1], pz = P[3 * v + 2];
    const nl = Math.hypot(N[3 * v], N[3 * v + 1], N[3 * v + 2]);
    if (nl < 1e-12) continue;
    const nx = N[3 * v] / nl, ny = N[3 * v + 1] / nl, nz = N[3 * v + 2] / nl;
    const cx = cellOf(px, 0), cy = cellOf(py, 1), cz = cellOf(pz, 2);
    let best = maxD2, bx = 0, by = 0, bz = 0, found = false, bt = -1;
    for (let z = Math.max(0, cz - 1); z <= Math.min(n[2] - 1, cz + 1); z++) for (let y = Math.max(0, cy - 1); y <= Math.min(n[1] - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(n[0] - 1, cx + 1); x++) {
      const c = (z * n[1] + y) * n[0] + x;
      for (let q = count[c]; q < count[c + 1]; q++) {
        const t = list[q];
        if (stamp[t] === v) continue;
        stamp[t] = v;
        const a = 3 * SI[3 * t], b = 3 * SI[3 * t + 1], cc = 3 * SI[3 * t + 2];
        const r = closestOnTriangle(px, py, pz, SP, a, b, cc);
        const d2 = (r[0] - px) ** 2 + (r[1] - py) ** 2 + (r[2] - pz) ** 2;
        if (d2 >= best) continue;
        const ex = SP[b] - SP[a], ey = SP[b + 1] - SP[a + 1], ez = SP[b + 2] - SP[a + 2], fx = SP[cc] - SP[a], fy = SP[cc + 1] - SP[a + 1], fz = SP[cc + 2] - SP[a + 2];
        const tx = ey * fz - ez * fy, ty = ez * fx - ex * fz, tz = ex * fy - ey * fx, tl = Math.hypot(tx, ty, tz);
        if (tl < 1e-18 || (tx * nx + ty * ny + tz * nz) * sgn / tl < 0.3) continue;
        best = d2; bx = r[0]; by = r[1]; bz = r[2]; found = true; bt = t;
      }
    }
    if (!found) continue;
    src[v] = bt;
    // crease: when several distinct source planes are close, put the vertex on their common line / corner instead of on one face
    const planes = [];
    for (let z = Math.max(0, cz - 1); z <= Math.min(n[2] - 1, cz + 1); z++) for (let y = Math.max(0, cy - 1); y <= Math.min(n[1] - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(n[0] - 1, cx + 1); x++) {
      const c = (z * n[1] + y) * n[0] + x;
      for (let q = count[c]; q < count[c + 1]; q++) {
        const t = list[q];
        if (stamp[t] === -2 - v) continue;
        stamp[t] = -2 - v;
        const a = 3 * SI[3 * t], b = 3 * SI[3 * t + 1], cc = 3 * SI[3 * t + 2];
        const r = closestOnTriangle(bx, by, bz, SP, a, b, cc);
        if ((r[0] - bx) ** 2 + (r[1] - by) ** 2 + (r[2] - bz) ** 2 > CREASE_R2 * h * h) continue;
        const ex = SP[b] - SP[a], ey = SP[b + 1] - SP[a + 1], ez = SP[b + 2] - SP[a + 2], fx = SP[cc] - SP[a], fy = SP[cc + 1] - SP[a + 1], fz = SP[cc + 2] - SP[a + 2];
        const tx = ey * fz - ez * fy, ty = ez * fx - ex * fz, tz = ex * fy - ey * fx, tl = Math.hypot(tx, ty, tz);
        if (tl < 1e-18) continue;
        const qx = sgn * tx / tl, qy = sgn * ty / tl, qz = sgn * tz / tl;
        if (qx * nx + qy * ny + qz * nz < 0.3) continue;
        const off = qx * SP[a] + qy * SP[a + 1] + qz * SP[a + 2];
        const same = planes.find((pl) => pl.n[0] * qx + pl.n[1] * qy + pl.n[2] * qz > 0.985 && Math.abs(pl.off - off) < 0.05 * h);
        if (!same && planes.length < 8) planes.push({ n: [qx, qy, qz], off });
      }
    }
    if (planes.length >= 2) {
      const w0 = 0.08;
      let m00 = w0, m01 = 0, m02 = 0, m11 = w0, m12 = 0, m22 = w0, r0 = w0 * bx, r1 = w0 * by, r2 = w0 * bz;
      for (const pl of planes) {
        const [a, b, c] = pl.n;
        m00 += a * a; m01 += a * b; m02 += a * c; m11 += b * b; m12 += b * c; m22 += c * c;
        r0 += a * pl.off; r1 += b * pl.off; r2 += c * pl.off;
      }
      const det = m00 * (m11 * m22 - m12 * m12) - m01 * (m01 * m22 - m12 * m02) + m02 * (m01 * m12 - m11 * m02);
      if (Math.abs(det) > 1e-9) {
        const x = (r0 * (m11 * m22 - m12 * m12) - m01 * (r1 * m22 - m12 * r2) + m02 * (r1 * m12 - m11 * r2)) / det;
        const y = (m00 * (r1 * m22 - m12 * r2) - r0 * (m01 * m22 - m12 * m02) + m02 * (m01 * r2 - r1 * m02)) / det;
        const zz = (m00 * (m11 * r2 - r1 * m12) - m01 * (m01 * r2 - r1 * m02) + r0 * (m01 * m12 - m11 * m02)) / det;
        if ((x - bx) ** 2 + (y - by) ** 2 + (zz - bz) ** 2 < CREASE_M2 * h * h) { bx = x; by = y; bz = zz; }
      }
    }
    out[3 * v] = bx; out[3 * v + 1] = by; out[3 * v + 2] = bz; moved++;
  }
  P.set(out);
  return { share: moved / V, src };
}

function closestOnTriangle(px, py, pz, P, a, b, c) {
  const abx = P[b] - P[a], aby = P[b + 1] - P[a + 1], abz = P[b + 2] - P[a + 2];
  const acx = P[c] - P[a], acy = P[c + 1] - P[a + 1], acz = P[c + 2] - P[a + 2];
  const apx = px - P[a], apy = py - P[a + 1], apz = pz - P[a + 2];
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [P[a], P[a + 1], P[a + 2]];
  const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [P[b], P[b + 1], P[b + 2]];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [P[a] + abx * v, P[a + 1] + aby * v, P[a + 2] + abz * v]; }
  const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [P[c], P[c + 1], P[c + 2]];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [P[a] + acx * w, P[a + 1] + acy * w, P[a + 2] + acz * w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [P[b] + (P[c] - P[b]) * w, P[b + 1] + (P[c + 1] - P[b + 1]) * w, P[b + 2] + (P[c + 2] - P[b + 2]) * w]; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return [P[a] + abx * v + acx * w, P[a + 1] + aby * v + acy * w, P[a + 2] + abz * v + acz * w];
}

/** One round of Laplacian smoothing that only moves vertices along the surface (the normal part of the step is removed). */
function tangentialSmooth(P, I) {
  const V = P.length / 3;
  const sum = new Float64Array(V * 3), cnt = new Int32Array(V), N = new Float64Array(V * 3);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2], vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]]) {
      N[3 * p] += nx; N[3 * p + 1] += ny; N[3 * p + 2] += nz;
      sum[3 * p] += P[3 * q] + P[3 * r]; sum[3 * p + 1] += P[3 * q + 1] + P[3 * r + 1]; sum[3 * p + 2] += P[3 * q + 2] + P[3 * r + 2];
      cnt[p] += 2;
    }
  }
  const out = new Float32Array(P.length);
  for (let v = 0; v < V; v++) {
    if (!cnt[v]) { out[3 * v] = P[3 * v]; out[3 * v + 1] = P[3 * v + 1]; out[3 * v + 2] = P[3 * v + 2]; continue; }
    const dx = sum[3 * v] / cnt[v] - P[3 * v], dy = sum[3 * v + 1] / cnt[v] - P[3 * v + 1], dz = sum[3 * v + 2] / cnt[v] - P[3 * v + 2];
    const nl = Math.hypot(N[3 * v], N[3 * v + 1], N[3 * v + 2]) || 1, nx = N[3 * v] / nl, ny = N[3 * v + 1] / nl, nz = N[3 * v + 2] / nl;
    const dn = dx * nx + dy * ny + dz * nz;
    out[3 * v] = P[3 * v] + 0.5 * (dx - dn * nx); out[3 * v + 1] = P[3 * v + 1] + 0.5 * (dy - dn * ny); out[3 * v + 2] = P[3 * v + 2] + 0.5 * (dz - dn * nz);
  }
  P.set(out);
}
