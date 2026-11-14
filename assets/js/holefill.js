/**
 * holefill.js - 100% client-side hole filling for triangle meshes.
 *
 * Pure typed-array code (no three.js import), so it also runs inside a Web Worker
 * and in plain Node tests. Nothing here ever leaves the browser.
 *
 * Pipeline per boundary loop:
 *   1. Robust loop tracing by walking vertex fans (pinch vertices are handled, no hole is skipped)
 *   2. 3D-aware classification: flat lid vs. continuation of a curved surface
 *   3. Flat   -> ear clipping, wound along the loop (no dependence on the projection handedness)
 *   4. Smooth -> ear clipping + refinement (Liepa) + Delaunay-style flips
 *                + thin-plate fairing (minimise the squared scale-dependent umbrella Laplacian,
 *                  boundary + 1-ring fixed => tangent continuous), with safety nets.
 *
 * Triangles are ALWAYS emitted along the loop direction, which is the reverse of the
 * neighbouring triangle edge, so the patch is consistently wound with the mesh.
 */

export const HOLEFILL_DEFAULTS = {
  mode: 'auto',               // 'auto' | 'flat' | 'fair'
  maxFairBoundaryEdges: 500,  // larger loops fall back to flat
  minFairBoundaryEdges: 5,    // tiny loops are always flat
  flatPlanarity: 0.02,        // boundary deviation from best-fit plane / diameter above this => curved
  flatTiltDeg: 8,             // neighbours tilted less than this against the patch plane => flat plate
  lidPerpDeg: 80,             // neighbours (nearly) perpendicular to the patch plane => flat lid on a prism
  maxDisplacementRatio: 0.5,  // fairing may not move a vertex further than ratio * hole diameter
  maxPatchVertices: 20000,
  cgIterations: 3000,
  maxFairTriangles: 3000,     // interior is meshed coarser than the rim if the hole would need more triangles
  selfIntersectionCheck: true,
  maxHoleDiameter: Infinity,  // holes larger than this (model units) are skipped
  shouldFill: null,           // optional (holeInfo) => boolean, e.g. user selection
  checkCallback: null,        // optional abort/timeout hook, may throw
};

/* ------------------------------------------------------------------ topology */

function buildTopology(indices, N) {
  const T = indices.length / 3;
  const first = new Map();
  const second = new Map();
  const nm = new Set();
  const key = (a, b) => (a < b ? a * N + b : b * N + a);
  for (let t = 0; t < T; t++) {
    const a = indices[3 * t], b = indices[3 * t + 1], c = indices[3 * t + 2];
    if (a === b || b === c || c === a) continue; // collapsed triangles carry no surface
    for (let e = 0; e < 3; e++) {
      const p = e === 0 ? a : e === 1 ? b : c;
      const q = e === 0 ? b : e === 1 ? c : a;
      const k = key(p, q);
      if (!first.has(k)) first.set(k, t);
      else if (!second.has(k)) second.set(k, t);
      else nm.add(k);
    }
  }
  const boundary = [];
  for (const [k, t] of first) if (!second.has(k) && !nm.has(k)) boundary.push([k, t]);
  return { N, key, first, second, nm, boundary };
}

function thirdVertex(indices, t, a, b) {
  for (let k = 0; k < 3; k++) {
    const v = indices[3 * t + k];
    if (v !== a && v !== b) return v;
  }
  return -1;
}

/**
 * Rotate around vertex `vtx`, starting at triangle `t` which contains the boundary edge {vtx, other},
 * until the next boundary edge at `vtx` is found. Works on undirected edges only.
 */
function nextBoundaryAt(indices, topo, t, vtx, other) {
  let tri = t, prev = other;
  for (let guard = 0; guard < 100000; guard++) {
    const third = thirdVertex(indices, tri, vtx, prev);
    if (third < 0) return null;
    const k = topo.key(vtx, third);
    if (topo.nm.has(k)) return null;
    const s = topo.second.get(k);
    if (s === undefined) return { tri, other: third }; // boundary edge {vtx, third} inside `tri`
    const f = topo.first.get(k);
    tri = f === tri ? s : f;
    prev = third;
  }
  return null;
}

function splitRepeated(verts, tris) {
  const out = [];
  const sv = [], st = [];
  const pos = new Map();
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    if (pos.has(v)) {
      const p = pos.get(v);
      const subV = sv.splice(p), subT = st.splice(p);
      for (const x of subV) pos.delete(x);
      if (subV.length >= 3) out.push({ verts: subV, tris: subT });
    }
    pos.set(v, sv.length);
    sv.push(v);
    st.push(tris[i]);
  }
  if (sv.length >= 3) out.push({ verts: sv, tris: st });
  return out;
}

/**
 * Find all boundary loops. Each loop is {verts, tris}: verts[i] -> verts[i+1] is the HOLE direction
 * (reverse of the neighbouring triangle's edge) and tris[i] is the triangle owning that edge.
 */
export function findBoundaryLoops(indices, vertexCount) {
  const topo = buildTopology(indices, vertexCount);
  const loops = [];
  const failed = [];
  const visited = new Set();
  for (const [k0, t0] of topo.boundary) {
    if (visited.has(k0)) continue;
    // directed edge a->b in the triangle; hole direction is b->a
    let from = -1, to = -1;
    for (let e = 0; e < 3; e++) {
      const p = indices[3 * t0 + e], q = indices[3 * t0 + (e + 1) % 3];
      if (topo.key(p, q) === k0) { from = q; to = p; break; }
    }
    if (from < 0) continue;
    visited.add(k0);
    const verts = [from], tris = [t0];
    let cur = { tri: t0, v: to, other: from };
    let closed = false, ok = true;
    for (let guard = 0; guard < 10000000; guard++) {
      const nxt = nextBoundaryAt(indices, topo, cur.tri, cur.v, cur.other);
      if (!nxt) { ok = false; break; }
      const kk = topo.key(cur.v, nxt.other);
      if (kk === k0) { closed = true; break; }
      if (visited.has(kk)) { ok = false; break; }
      visited.add(kk);
      verts.push(cur.v);
      tris.push(nxt.tri);
      cur = { tri: nxt.tri, v: nxt.other, other: cur.v };
    }
    if (!closed || !ok) { failed.push({ reason: 'non-manifold-boundary', edges: verts.length }); continue; }
    if (verts.length < 3) continue;
    const parts = splitRepeated(verts, tris);
    for (const p of parts) loops.push(p);
  }
  return { loops, failed, topo };
}

/**
 * Orientation- and order-independent numeric key of a triangle (quantised to 0.1 micron units).
 * Lets later pipeline stages (which reorder/flip triangles) recognise the triangles of a patch again.
 */
export function triangleKey(positions, a, b, c) {
  let s = 0, x = 0;
  for (const v of [a, b, c]) {
    const qx = Math.round(positions[3 * v] * 1e4), qy = Math.round(positions[3 * v + 1] * 1e4), qz = Math.round(positions[3 * v + 2] * 1e4);
    s = (s + (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791))) >>> 0;
    x ^= (Math.imul(qx, 2654435761) + Math.imul(qy, 40503) + Math.imul(qz, 2246822519)) | 0;
  }
  return s * 1048576 + ((x >>> 0) & 0xFFFFF);
}

/* ------------------------------------------------------------------ small vector helpers */

const norm3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);

function newellNormal(P, ids) {
  let nx = 0, ny = 0, nz = 0;
  const n = ids.length;
  for (let i = 0; i < n; i++) {
    const a = ids[i] * 3, b = ids[(i + 1) % n] * 3;
    nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
  }
  return [nx, ny, nz];
}

function triNormal(P, a, b, c) {
  const ax = P[b * 3] - P[a * 3], ay = P[b * 3 + 1] - P[a * 3 + 1], az = P[b * 3 + 2] - P[a * 3 + 2];
  const bx = P[c * 3] - P[a * 3], by = P[c * 3 + 1] - P[a * 3 + 1], bz = P[c * 3 + 2] - P[a * 3 + 2];
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

/* ------------------------------------------------------------------ loop analysis */

export function analyzeLoop(positions, indices, loop) {
  const n = loop.verts.length;
  const P = new Float64Array(n * 3);
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    const g = loop.verts[i];
    P[3 * i] = positions[3 * g]; P[3 * i + 1] = positions[3 * g + 1]; P[3 * i + 2] = positions[3 * g + 2];
    cx += P[3 * i]; cy += P[3 * i + 1]; cz += P[3 * i + 2];
  }
  cx /= n; cy /= n; cz /= n;
  const ids = Array.from({ length: n }, (_, i) => i);
  let [nx, ny, nz] = newellNormal(P, ids);
  const nl = norm3(nx, ny, nz);
  let radius = 0, perimeter = 0;
  for (let i = 0; i < n; i++) {
    radius = Math.max(radius, norm3(P[3 * i] - cx, P[3 * i + 1] - cy, P[3 * i + 2] - cz));
    const j = (i + 1) % n;
    perimeter += norm3(P[3 * j] - P[3 * i], P[3 * j + 1] - P[3 * i + 1], P[3 * j + 2] - P[3 * i + 2]);
  }
  const diameter = 2 * radius;
  let maxDev = 0, tiltDeg = 0;
  if (nl > 1e-18) {
    nx /= nl; ny /= nl; nz /= nl;
    for (let i = 0; i < n; i++) {
      maxDev = Math.max(maxDev, Math.abs((P[3 * i] - cx) * nx + (P[3 * i + 1] - cy) * ny + (P[3 * i + 2] - cz) * nz));
    }
    // angle between the patch plane normal and the normals of the triangles bordering the hole (sign-agnostic)
    let sum = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      const t = loop.tris[i];
      const a = indices[3 * t], b = indices[3 * t + 1], c = indices[3 * t + 2];
      const tn = triNormal(positions, a, b, c);
      const tl = norm3(tn[0], tn[1], tn[2]);
      if (tl < 1e-18) continue;
      const d = Math.min(1, Math.abs((tn[0] * nx + tn[1] * ny + tn[2] * nz) / tl));
      sum += Math.acos(d); cnt++;
    }
    tiltDeg = cnt ? (sum / cnt) * 180 / Math.PI : 0;
  }
  return {
    edges: n, centroid: [cx, cy, cz], normal: nl > 1e-18 ? [nx, ny, nz] : [0, 0, 0],
    diameter, perimeter, planarity: diameter > 0 ? maxDev / diameter : 0, tiltDeg,
    degenerate: nl <= 1e-18,
  };
}

function decideMode(info, opts) {
  if (opts.mode === 'flat') return 'flat';
  const n = info.edges;
  if (n < opts.minFairBoundaryEdges) return 'flat';
  if (opts.mode === 'fair') return 'fair';
  if (info.planarity > opts.flatPlanarity) return 'fair';
  if (info.tiltDeg < opts.flatTiltDeg || info.tiltDeg > opts.lidPerpDeg) return 'flat';
  return 'fair';
}

/* ------------------------------------------------------------------ ear clipping (3D aware wound) */

function earClip(P, n, checkCallback) {
  const ids = Array.from({ length: n }, (_, i) => i);
  let [nx, ny, nz] = newellNormal(P, ids);
  const nl = norm3(nx, ny, nz);
  if (nl < 1e-18) return { tris: [], forced: 0, failed: true };
  nx /= nl; ny /= nl; nz /= nl;
  // right-handed basis with e1 x e2 = n, so a loop that is CCW about n is CCW in (u, v)
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  let hx = 0, hy = 0, hz = 0;
  if (ax <= ay && ax <= az) hx = 1; else if (ay <= az) hy = 1; else hz = 1;
  let e1x = hy * nz - hz * ny, e1y = hz * nx - hx * nz, e1z = hx * ny - hy * nx;
  const e1l = norm3(e1x, e1y, e1z);
  e1x /= e1l; e1y /= e1l; e1z /= e1l;
  const e2x = ny * e1z - nz * e1y, e2y = nz * e1x - nx * e1z, e2z = nx * e1y - ny * e1x;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += P[3 * i]; cy += P[3 * i + 1]; cz += P[3 * i + 2]; }
  cx /= n; cy /= n; cz /= n;
  const u = new Float64Array(n), v = new Float64Array(n);
  let scale = 0;
  for (let i = 0; i < n; i++) {
    const dx = P[3 * i] - cx, dy = P[3 * i + 1] - cy, dz = P[3 * i + 2] - cz;
    u[i] = dx * e1x + dy * e1y + dz * e1z;
    v[i] = dx * e2x + dy * e2y + dz * e2z;
    scale = Math.max(scale, Math.abs(u[i]), Math.abs(v[i]));
  }
  const eps = 1e-12 * scale * scale;
  const prv = new Int32Array(n), nxt = new Int32Array(n);
  for (let i = 0; i < n; i++) { prv[i] = (i + n - 1) % n; nxt[i] = (i + 1) % n; }
  const cross = (a, b, c) => (u[b] - u[a]) * (v[c] - v[a]) - (v[b] - v[a]) * (u[c] - u[a]);
  const tris = [];
  let alive = n, cur = 0, forced = 0, steps = 0;
  while (alive > 3) {
    let found = -1, best = -Infinity, bestI = -1;
    let i = cur;
    for (let c = 0; c < alive; c++, i = nxt[i]) {
      if ((++steps & 4095) === 0 && checkCallback) checkCallback();
      const a = prv[i], b = nxt[i];
      const cr = cross(a, i, b);
      if (cr > best) { best = cr; bestI = i; }
      if (cr <= eps) continue;
      let blocked = false;
      for (let j = nxt[b]; j !== a; j = nxt[j]) {
        if (u[j] === u[a] && v[j] === v[a]) continue;
        if (u[j] === u[b] && v[j] === v[b]) continue;
        if (u[j] === u[i] && v[j] === v[i]) continue;
        const c1 = cross(a, i, j), c2 = cross(i, b, j), c3 = cross(b, a, j);
        if (c1 >= -eps && c2 >= -eps && c3 >= -eps) { blocked = true; break; }
      }
      if (!blocked) { found = i; break; }
    }
    if (found < 0) { found = bestI; forced++; }
    const a = prv[found], b = nxt[found];
    tris.push(a, found, b);
    nxt[a] = b; prv[b] = a;
    cur = b;
    alive--;
  }
  const a = cur, b = nxt[a], c = nxt[b];
  tris.push(a, b, c);
  return { tris, forced, failed: false };
}

/* ------------------------------------------------------------------ refinement and flips */

function flipSweeps(P, tris, maxSweeps) {
  const nV = P.length / 3;
  const key = (a, b) => (a < b ? a * nV + b : b * nV + a);
  let totalFlips = 0;
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    const T = tris.length / 3;
    const edges = new Map();
    for (let t = 0; t < T; t++) {
      for (let e = 0; e < 3; e++) {
        const k = key(tris[3 * t + e], tris[3 * t + (e + 1) % 3]);
        const l = edges.get(k);
        if (l) l.push(t); else edges.set(k, [t]);
      }
    }
    const touched = new Uint8Array(T);
    const created = new Set();
    let flips = 0;
    for (const [k, list] of edges) {
      if (list.length !== 2) continue;
      const t0 = list[0], t1 = list[1];
      if (touched[t0] || touched[t1]) continue;
      let a = -1, b = -1, c = -1;
      for (let e = 0; e < 3; e++) {
        const p = tris[3 * t0 + e], q = tris[3 * t0 + (e + 1) % 3];
        if (key(p, q) === k) { a = p; b = q; c = tris[3 * t0 + (e + 2) % 3]; break; }
      }
      const d = thirdVertex(tris, t1, a, b);
      if (a < 0 || d < 0) continue;
      const nk = key(c, d);
      if (edges.has(nk) || created.has(nk)) continue;
      // Delaunay test via cotangents at c and d: flip if cot(c) + cot(d) < 0
      const cot = (o, p, q) => {
        const ux = P[3 * p] - P[3 * o], uy = P[3 * p + 1] - P[3 * o + 1], uz = P[3 * p + 2] - P[3 * o + 2];
        const wx = P[3 * q] - P[3 * o], wy = P[3 * q + 1] - P[3 * o + 1], wz = P[3 * q + 2] - P[3 * o + 2];
        const dot = ux * wx + uy * wy + uz * wz;
        const cr = norm3(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
        return dot / Math.max(cr, 1e-300);
      };
      if (cot(c, a, b) + cot(d, a, b) >= -1e-9) continue;
      // geometric validity: new triangles must keep the orientation of the old pair
      const n0 = triNormal(P, a, b, c), n1 = triNormal(P, b, a, d);
      const ref = [n0[0] + n1[0], n0[1] + n1[1], n0[2] + n1[2]];
      const m0 = triNormal(P, a, d, c), m1 = triNormal(P, d, b, c);
      const dot0 = m0[0] * ref[0] + m0[1] * ref[1] + m0[2] * ref[2];
      const dot1 = m1[0] * ref[0] + m1[1] * ref[1] + m1[2] * ref[2];
      if (dot0 <= 0 || dot1 <= 0) continue;
      tris[3 * t0] = a; tris[3 * t0 + 1] = d; tris[3 * t0 + 2] = c;
      tris[3 * t1] = d; tris[3 * t1 + 1] = b; tris[3 * t1 + 2] = c;
      touched[t0] = 1; touched[t1] = 1; created.add(nk);
      flips++;
    }
    totalFlips += flips;
    if (!flips) break;
  }
  return totalFlips;
}

/** Liepa-style centroid refinement: P/sigma are grown in place. Returns number of inserted vertices. */
function refinePatch(P, sigma, tris, maxVertices) {
  const alpha = Math.SQRT2;
  let inserted = 0;
  for (let pass = 0; pass < 24; pass++) {
    const next = [];
    let changed = false;
    const T = tris.length / 3;
    for (let t = 0; t < T; t++) {
      const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
      const cx = (P[3 * a] + P[3 * b] + P[3 * c]) / 3;
      const cy = (P[3 * a + 1] + P[3 * b + 1] + P[3 * c + 1]) / 3;
      const cz = (P[3 * a + 2] + P[3 * b + 2] + P[3 * c + 2]) / 3;
      const sc = (sigma[a] + sigma[b] + sigma[c]) / 3;
      let split = P.length / 3 < maxVertices;
      if (split) {
        for (const v of [a, b, c]) {
          const d = alpha * norm3(cx - P[3 * v], cy - P[3 * v + 1], cz - P[3 * v + 2]);
          if (!(d > sc && d > sigma[v])) { split = false; break; }
        }
      }
      if (split) {
        const m = P.length / 3;
        P.push(cx, cy, cz); sigma.push(sc);
        next.push(a, b, m, b, c, m, c, a, m);
        changed = true; inserted++;
      } else {
        next.push(a, b, c);
      }
    }
    tris.length = 0;
    for (let i = 0; i < next.length; i++) tris.push(next[i]);
    if (!changed) break;
    flipSweeps(P, tris, 8);
  }
  return inserted;
}

/* ------------------------------------------------------------------ fairing (CGLS on the squared umbrella) */

function cgls(rowStart, cols, vals, nRows, nCols, b, x, iterations, checkCallback) {
  const Ax = (xv, out) => {
    for (let r = 0; r < nRows; r++) {
      let s = 0;
      for (let k = rowStart[r]; k < rowStart[r + 1]; k++) s += vals[k] * xv[cols[k]];
      out[r] = s;
    }
  };
  const Atr = (rv, out) => {
    out.fill(0);
    for (let r = 0; r < nRows; r++) {
      const rr = rv[r];
      if (rr === 0) continue;
      for (let k = rowStart[r]; k < rowStart[r + 1]; k++) out[cols[k]] += vals[k] * rr;
    }
  };
  const r = new Float64Array(nRows), s = new Float64Array(nCols), p = new Float64Array(nCols), q = new Float64Array(nRows);
  Ax(x, q);
  for (let i = 0; i < nRows; i++) r[i] = b[i] - q[i];
  Atr(r, s);
  p.set(s);
  let gamma = 0;
  for (let i = 0; i < nCols; i++) gamma += s[i] * s[i];
  const g0 = gamma;
  if (g0 < 1e-30) return;
  for (let it = 0; it < iterations; it++) {
    if (checkCallback && (it & 63) === 63) checkCallback();
    Ax(p, q);
    let qq = 0;
    for (let i = 0; i < nRows; i++) qq += q[i] * q[i];
    if (qq < 1e-300) break;
    const a = gamma / qq;
    for (let i = 0; i < nCols; i++) x[i] += a * p[i];
    for (let i = 0; i < nRows; i++) r[i] -= a * q[i];
    Atr(r, s);
    let g1 = 0;
    for (let i = 0; i < nCols; i++) g1 += s[i] * s[i];
    if (g1 < g0 * 1e-20) break;
    const beta = g1 / gamma;
    gamma = g1;
    for (let i = 0; i < nCols; i++) p[i] = s[i] + beta * p[i];
  }
}

/**
 * Move the free vertices (index >= nFixed) so that the discrete thin plate energy
 * sum |umbrella(x_v)|^2 over (free vertices + loop vertices) is minimal.
 * Loop vertices and ring vertices stay fixed, which gives tangent continuity at the rim.
 */
function fairPatch(P, nLoop, nFixed, tris, ringPairs, iterations, checkCallback) {
  const nTotal = P.length / 3;
  const nFree = nTotal - nFixed;
  if (nFree <= 0) return;
  const nbr = new Array(nTotal);
  for (let i = 0; i < nTotal; i++) nbr[i] = new Set();
  const link = (a, b) => { nbr[a].add(b); nbr[b].add(a); };
  for (let t = 0; t < tris.length / 3; t++) {
    const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
    link(a, b); link(b, c); link(c, a);
  }
  for (let i = 0; i < ringPairs.length; i += 2) link(ringPairs[i], ringPairs[i + 1]);

  const rows = [];
  for (let i = 0; i < nLoop; i++) rows.push(i);
  for (let i = nFixed; i < nTotal; i++) rows.push(i);
  const rowStart = new Int32Array(rows.length + 1);
  const cols = [], vals = [];
  const C = [new Float64Array(rows.length), new Float64Array(rows.length), new Float64Array(rows.length)];
  for (let r = 0; r < rows.length; r++) {
    const v = rows[r];
    rowStart[r] = cols.length;
    let W = 0;
    const w = new Map();
    for (const j of nbr[v]) {
      const d = Math.max(1e-12, norm3(P[3 * j] - P[3 * v], P[3 * j + 1] - P[3 * v + 1], P[3 * j + 2] - P[3 * v + 2]));
      w.set(j, 1 / d); W += 1 / d;
    }
    const add = (j, coef) => {
      if (j >= nFixed) { cols.push(j - nFixed); vals.push(coef); }
      else for (let ax = 0; ax < 3; ax++) C[ax][r] += coef * P[3 * j + ax];
    };
    for (const [j, wj] of w) add(j, wj / W);
    add(v, -1);
  }
  rowStart[rows.length] = cols.length;
  const colsA = Int32Array.from(cols), valsA = Float64Array.from(vals);
  for (let ax = 0; ax < 3; ax++) {
    const b = new Float64Array(rows.length);
    for (let r = 0; r < rows.length; r++) b[r] = -C[ax][r];
    const x = new Float64Array(nFree);
    for (let i = 0; i < nFree; i++) x[i] = P[3 * (nFixed + i) + ax];
    cgls(rowStart, colsA, valsA, rows.length, nFree, b, x, iterations, checkCallback);
    for (let i = 0; i < nFree; i++) P[3 * (nFixed + i) + ax] = x[i];
  }
}

/* ------------------------------------------------------------------ self-intersection safety net */

function segTri(o, d, a, b, c) {
  // Moeller-Trumbore for the open segment o + t d, t in (eps, 1-eps), strictly inside the triangle
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-18) return false;
  const inv = 1 / det;
  const tx = o[0] - a[0], ty = o[1] - a[1], tz = o[2] - a[2];
  const u = (tx * px + ty * py + tz * pz) * inv;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  const e = 1e-6;
  return u > e && v > e && u + v < 1 - e && t > e && t < 1 - e;
}

function makeGrid(positions, indices) {
  const V = positions.length / 3, T = indices.length / 3;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < V; i++) for (let k = 0; k < 3; k++) {
    const x = positions[3 * i + k];
    if (x < mn[k]) mn[k] = x;
    if (x > mx[k]) mx[k] = x;
  }
  const diag = norm3(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const cell = diag / 64;
  const K = 1 << 10;
  const cellOf = (x, k) => Math.max(0, Math.min(K - 1, Math.floor((x - mn[k]) / cell)));
  const keyOf = (ix, iy, iz) => ix + iy * K + iz * K * K;
  const cells = new Map();
  const big = [];
  for (let t = 0; t < T; t++) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 3; c++) {
      const v = indices[3 * t + c];
      for (let k = 0; k < 3; k++) {
        const x = positions[3 * v + k];
        if (x < lo[k]) lo[k] = x;
        if (x > hi[k]) hi[k] = x;
      }
    }
    const i0 = cellOf(lo[0], 0), i1 = cellOf(hi[0], 0), j0 = cellOf(lo[1], 1), j1 = cellOf(hi[1], 1), k0 = cellOf(lo[2], 2), k1 = cellOf(hi[2], 2);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1) > 512) { big.push(t); continue; }
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
      const key = keyOf(i, j, k);
      const l = cells.get(key);
      if (l) l.push(t); else cells.set(key, [t]);
    }
  }
  return {
    query(lo, hi) {
      const out = new Set(big);
      const i0 = cellOf(lo[0], 0), i1 = cellOf(hi[0], 0), j0 = cellOf(lo[1], 1), j1 = cellOf(hi[1], 1), k0 = cellOf(lo[2], 2), k1 = cellOf(hi[2], 2);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
        const l = cells.get(keyOf(i, j, k));
        if (l) for (const t of l) out.add(t);
      }
      return out;
    },
  };
}

function patchIntersectsMesh(grid, positions, indices, P, tris, localToGlobal, loopSet) {
  const pt = (i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i++) {
    const v = tris[i];
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[3 * v + k]); hi[k] = Math.max(hi[k], P[3 * v + k]); }
  }
  const pad = 1e-6;
  for (let k = 0; k < 3; k++) { lo[k] -= pad; hi[k] += pad; }
  const cand = grid.query(lo, hi);
  const gp = (g) => [positions[3 * g], positions[3 * g + 1], positions[3 * g + 2]];
  for (const t of cand) {
    const g0 = indices[3 * t], g1 = indices[3 * t + 1], g2 = indices[3 * t + 2];
    if (loopSet.has(g0) || loopSet.has(g1) || loopSet.has(g2)) continue; // adjacent to the rim
    const q = [gp(g0), gp(g1), gp(g2)];
    for (let pi = 0; pi < tris.length; pi += 3) {
      const p = [pt(tris[pi]), pt(tris[pi + 1]), pt(tris[pi + 2])];
      for (let e = 0; e < 3; e++) {
        const o = p[e], o2 = p[(e + 1) % 3];
        if (segTri(o, [o2[0] - o[0], o2[1] - o[1], o2[2] - o[2]], q[0], q[1], q[2])) return true;
      }
      for (let e = 0; e < 3; e++) {
        const o = q[e], o2 = q[(e + 1) % 3];
        if (segTri(o, [o2[0] - o[0], o2[1] - o[1], o2[2] - o[2]], p[0], p[1], p[2])) return true;
      }
    }
  }
  return false;
}

/* ------------------------------------------------------------------ per-hole fill */

function buildVertTris(indices, V) {
  const start = new Uint32Array(V + 1);
  for (let i = 0; i < indices.length; i++) start[indices[i] + 1]++;
  for (let v = 0; v < V; v++) start[v + 1] += start[v];
  const cur = Uint32Array.from(start.subarray(0, V));
  const list = new Uint32Array(indices.length);
  for (let t = 0; t < indices.length / 3; t++) for (let k = 0; k < 3; k++) list[cur[indices[3 * t + k]]++] = t;
  return { start, list };
}

function patchArea(P, tris) {
  let s = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const n = triNormal(P, tris[i], tris[i + 1], tris[i + 2]);
    s += 0.5 * norm3(n[0], n[1], n[2]);
  }
  return s;
}

/**
 * Try the smooth fill. Returns {P, tris, nFixed} (local numbering) or {reject: reason}.
 */
function tryFair(ctx, loop, info, opts) {
  const { positions, indices } = ctx;
  const n = loop.verts.length;
  const P = [];
  const localOf = new Map();
  for (let i = 0; i < n; i++) {
    const g = loop.verts[i];
    localOf.set(g, i);
    P.push(positions[3 * g], positions[3 * g + 1], positions[3 * g + 2]);
  }
  const vt = ctx.vertTris();
  const ringPairs = [];
  for (let i = 0; i < n; i++) {
    const g = loop.verts[i];
    for (let q = vt.start[g]; q < vt.start[g + 1]; q++) {
      const t = vt.list[q];
      for (let k = 0; k < 3; k++) {
        const v = indices[3 * t + k];
        if (v === g) continue;
        let l = localOf.get(v);
        if (l === undefined) {
          l = P.length / 3;
          localOf.set(v, l);
          P.push(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]);
        }
        ringPairs.push(i, l);
      }
    }
  }
  const nFixed = P.length / 3;
  // ear clip on the loop vertices only (the first n local vertices)
  const ec = earClip(P.slice(0, 3 * n), n, opts.checkCallback);
  if (ec.failed) return { reject: 'degenerate-loop' };
  const tris = ec.tris.slice();
  const sigma = new Array(nFixed).fill(0);
  for (let i = 0; i < n; i++) {
    const a = (i + n - 1) % n, b = (i + 1) % n;
    const d1 = norm3(P[3 * i] - P[3 * a], P[3 * i + 1] - P[3 * a + 1], P[3 * i + 2] - P[3 * a + 2]);
    const d2 = norm3(P[3 * b] - P[3 * i], P[3 * b + 1] - P[3 * i + 1], P[3 * b + 2] - P[3 * i + 2]);
    sigma[i] = 0.5 * (d1 + d2);
  }
  // budget: an equilateral patch with edge sigma has area ~ 0.433 sigma^2 per triangle
  let meanSigma = 0;
  for (let i = 0; i < n; i++) meanSigma += sigma[i];
  meanSigma /= n;
  const ecArea = patchArea(P, tris);
  const estTris = ecArea / (0.433 * meanSigma * meanSigma);
  const coarsen = Math.max(1, Math.sqrt(estTris / opts.maxFairTriangles));
  if (coarsen > 1) for (let i = 0; i < n; i++) sigma[i] *= coarsen;
  flipSweeps(P, tris, 8);
  refinePatch(P, sigma, tris, opts.maxPatchVertices);
  const nTotal = P.length / 3;
  const initial = P.slice();
  const initNormals = [];
  for (let t = 0; t < tris.length; t += 3) initNormals.push(triNormal(initial, tris[t], tris[t + 1], tris[t + 2]));
  if (nTotal > nFixed) fairPatch(P, n, nFixed, tris, ringPairs, opts.cgIterations, opts.checkCallback);

  // safety net 1: displacement
  const maxMove = opts.maxDisplacementRatio * info.diameter;
  for (let i = nFixed; i < nTotal; i++) {
    if (norm3(P[3 * i] - initial[3 * i], P[3 * i + 1] - initial[3 * i + 1], P[3 * i + 2] - initial[3 * i + 2]) > maxMove) return { reject: 'displacement' };
  }
  // safety net 2: no flipped / collapsed patch triangles
  const minArea2 = 1e-12 * info.diameter * info.diameter;
  for (let t = 0, q = 0; t < tris.length; t += 3, q++) {
    const nn = triNormal(P, tris[t], tris[t + 1], tris[t + 2]);
    const len = norm3(nn[0], nn[1], nn[2]);
    if (len < minArea2) return { reject: 'collapsed' };
    const io = initNormals[q];
    if (nn[0] * io[0] + nn[1] * io[1] + nn[2] * io[2] <= 0) return { reject: 'flipped' };
  }
  // safety net 3: the patch may not cut through the rest of the mesh
  if (opts.selfIntersectionCheck) {
    const loopSet = new Set(loop.verts);
    const l2g = (l) => l;
    if (patchIntersectsMesh(ctx.grid(), positions, indices, P, tris, l2g, loopSet)) return { reject: 'self-intersection' };
  }
  return { P, tris, nFixed, nLoop: n };
}

/**
 * Fill all boundary loops of an indexed triangle mesh.
 *
 * @param {Float32Array|number[]} positions xyz per vertex
 * @param {Uint32Array|Uint16Array|number[]} indices triangle list
 * @returns {{positions: Float32Array, indices: Uint32Array, holes: object[], originalTriangleCount: number}}
 */
export function fillHoles(positions, indices, userOpts = {}) {
  const opts = { ...HOLEFILL_DEFAULTS, ...userOpts };
  const V0 = positions.length / 3;
  const T0 = indices.length / 3;
  const { loops, failed } = findBoundaryLoops(indices, V0);

  let vtCache = null, gridCache = null;
  const ctx = {
    positions, indices,
    vertTris: () => (vtCache || (vtCache = buildVertTris(indices, V0))),
    grid: () => (gridCache || (gridCache = makeGrid(positions, indices))),
  };

  const holes = [];
  const addPos = [];
  const addTris = [];
  let nextV = V0;

  failed.forEach((f) => holes.push({ id: holes.length, status: 'failed', reason: f.reason, edges: f.edges, mode: null }));

  loops.forEach((loop) => {
    if (opts.checkCallback) opts.checkCallback();
    const info = analyzeLoop(positions, indices, loop);
    const hole = {
      id: holes.length, edges: info.edges, diameter: info.diameter, perimeter: info.perimeter,
      centroid: info.centroid, planarity: info.planarity, tiltDeg: info.tiltDeg,
      mode: null, requestedMode: opts.mode, status: 'filled', reason: null, areaMm2: 0, patchTriangles: 0,
      boundaryVertices: loop.verts.slice(),
    };
    holes.push(hole);
    if (info.degenerate) { hole.status = 'failed'; hole.reason = 'degenerate-loop'; return; }
    if (info.diameter > opts.maxHoleDiameter || (opts.shouldFill && !opts.shouldFill(hole))) {
      hole.status = 'skipped'; hole.reason = 'excluded'; return;
    }
    let mode = decideMode(info, opts);
    let result = null;
    if (mode === 'fair') {
      if (info.edges > opts.maxFairBoundaryEdges) { mode = 'flat'; hole.reason = 'too-large-for-fair'; }
      else {
        result = tryFair(ctx, loop, info, opts);
        if (result.reject) { hole.reason = 'fair-rejected:' + result.reject; mode = 'flat'; result = null; }
      }
    }
    const n = loop.verts.length;
    if (mode === 'fair' && result) {
      const base = nextV;
      const nNew = result.P.length / 3 - result.nFixed;
      const map = (l) => (l < result.nLoop ? loop.verts[l] : base + (l - result.nFixed));
      for (let i = result.nFixed; i < result.P.length / 3; i++) addPos.push(result.P[3 * i], result.P[3 * i + 1], result.P[3 * i + 2]);
      for (let i = 0; i < result.tris.length; i++) addTris.push(map(result.tris[i]));
      nextV += nNew;
      hole.mode = 'fair';
      hole.patchTriangles = result.tris.length / 3;
      const full = new Float64Array(result.P);
      hole.areaMm2 = patchArea(full, result.tris);
    } else {
      const P = new Float64Array(n * 3);
      for (let i = 0; i < n; i++) {
        const g = loop.verts[i];
        P[3 * i] = positions[3 * g]; P[3 * i + 1] = positions[3 * g + 1]; P[3 * i + 2] = positions[3 * g + 2];
      }
      const ec = earClip(P, n, opts.checkCallback);
      if (ec.failed) { hole.status = 'failed'; hole.reason = 'degenerate-loop'; return; }
      for (let i = 0; i < ec.tris.length; i++) addTris.push(loop.verts[ec.tris[i]]);
      hole.mode = 'flat';
      hole.patchTriangles = ec.tris.length / 3;
      hole.areaMm2 = patchArea(P, ec.tris);
      if (ec.forced) hole.reason = (hole.reason ? hole.reason + ';' : '') + 'ear-forced:' + ec.forced;
    }
  });

  const outPos = new Float32Array(positions.length + addPos.length);
  outPos.set(positions);
  for (let i = 0; i < addPos.length; i++) outPos[positions.length + i] = addPos[i];
  const outIdx = new Uint32Array(indices.length + addTris.length);
  for (let i = 0; i < indices.length; i++) outIdx[i] = indices[i];
  for (let i = 0; i < addTris.length; i++) outIdx[indices.length + i] = addTris[i];
  const patchKeys = new Set();
  for (let t = T0; t < outIdx.length / 3; t++) patchKeys.add(triangleKey(outPos, outIdx[3 * t], outIdx[3 * t + 1], outIdx[3 * t + 2]));
  return { positions: outPos, indices: outIdx, holes, originalTriangleCount: T0, patchKeys };
}

/** Diagnose only: list holes with metrics, no geometry change (for a hole picker UI). */
export function listHoles(positions, indices, userOpts = {}) {
  const opts = { ...HOLEFILL_DEFAULTS, ...userOpts };
  const { loops, failed } = findBoundaryLoops(indices, positions.length / 3);
  const out = [];
  loops.forEach((loop) => {
    const info = analyzeLoop(positions, indices, loop);
    out.push({ id: out.length, edges: info.edges, diameter: info.diameter, centroid: info.centroid, planarity: info.planarity, tiltDeg: info.tiltDeg, mode: decideMode(info, opts), boundaryVertices: loop.verts });
  });
  return { holes: out, failed };
}
