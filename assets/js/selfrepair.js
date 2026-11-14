/**
 * selfrepair.js - resolves self-intersections locally (pure typed arrays, no three.js, runs in a Web Worker or in node).
 *
 * Method (union semantics, like a slicer would do):
 *  1. find the triangle pairs that pierce each other (selfintersect.js finds the triangles, here the pairs and the cut segments),
 *  2. split every affected triangle along the cut segments (constrained 2D triangulation, shared cut points are the same vertices),
 *  3. group the triangles into patches that the cut curves separate and decide per patch with the winding number whether it lies
 *     inside the solid. Patches inside are dropped, the rest stays.
 *  4. verify: the result must be closed (every edge used by exactly two triangles) and is searched for remaining intersections.
 * Anything that cannot be done safely (coplanar overlaps, touching exactly on a vertex, open meshes) ends with ok:false and a reason,
 * the input is never changed. The mesh must be welded (shared vertex indices) and consistently oriented.
 */
import { findSelfIntersections } from './selfintersect.js?v=2.0.0';

const MAX_TRIS = 400000;
const MAX_HIT = 20000;

export function signedVolume(P, I) {
  let v = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}

const ekey = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);

/** Winding number of the closed surface (P, I) around point (x,y,z): sum of solid angles / 4pi. */
export function winding(P, I, x, y, z) {
  let sum = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const ax = P[a] - x, ay = P[a + 1] - y, az = P[a + 2] - z;
    const bx = P[b] - x, by = P[b + 1] - y, bz = P[b + 2] - z;
    const cx = P[c] - x, cy = P[c + 1] - y, cz = P[c + 2] - z;
    const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const den = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (ax * cx + ay * cy + az * cz) * lb + (bx * cx + by * cy + bz * cz) * la;
    sum += 2 * Math.atan2(det, den);
  }
  return sum / (4 * Math.PI);
}

// ------------------------------------------------------------------ triangle / triangle cut segment

/**
 * Intersection segment of triangles a and b (general position only). Returns null for no cut, coplanar, or touching only.
 * Endpoints: { v } = existing vertex lies on the other triangle, { eu, ev, other } = edge (eu,ev) of one triangle pierces triangle `other`.
 */
function cutSegment(P, I, a, b, tol) {
  const A = [I[3 * a], I[3 * a + 1], I[3 * a + 2]], B = [I[3 * b], I[3 * b + 1], I[3 * b + 2]];
  const planeOf = (T) => {
    const p0 = 3 * T[0], p1 = 3 * T[1], p2 = 3 * T[2];
    const e1 = [P[p1] - P[p0], P[p1 + 1] - P[p0 + 1], P[p1 + 2] - P[p0 + 2]], e2 = [P[p2] - P[p0], P[p2 + 1] - P[p0 + 1], P[p2 + 2] - P[p0 + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    return { n, d: n[0] * P[p0] + n[1] * P[p0 + 1] + n[2] * P[p0 + 2], len: Math.hypot(n[0], n[1], n[2]) };
  };
  const pa = planeOf(A), pb = planeOf(B);
  if (pa.len < 1e-300 || pb.len < 1e-300) return null;
  const dist = (pl, v) => pl.n[0] * P[3 * v] + pl.n[1] * P[3 * v + 1] + pl.n[2] * P[3 * v + 2] - pl.d;
  // points where triangle X crosses the plane of Y
  const crossings = (X, Y, plY) => {
    const d = X.map((v) => { const x = dist(plY, v); return Math.abs(x) <= tol * plY.len ? 0 : x; });
    if (d[0] === 0 && d[1] === 0 && d[2] === 0) return 'coplanar';
    const pts = [];
    for (let k = 0; k < 3; k++) if (d[k] === 0) pts.push({ v: X[k] });
    for (let k = 0; k < 3; k++) {
      const m = (k + 1) % 3;
      if ((d[k] < 0 && d[m] > 0) || (d[k] > 0 && d[m] < 0)) pts.push({ eu: X[k], ev: X[m], other: Y });
    }
    return pts.length === 2 ? pts : null;
  };
  const cb = crossings(B, A, pa);
  if (cb === 'coplanar') return null;
  const ca = crossings(A, B, pb);
  if (ca === 'coplanar' || !cb || !ca) return null;
  const L = [pa.n[1] * pb.n[2] - pa.n[2] * pb.n[1], pa.n[2] * pb.n[0] - pa.n[0] * pb.n[2], pa.n[0] * pb.n[1] - pa.n[1] * pb.n[0]];
  if (Math.hypot(L[0], L[1], L[2]) < 1e-12 * pa.len * pb.len) return null;
  const crossPoint = (pt, plOther) => {
    if (pt.v !== undefined) return [P[3 * pt.v], P[3 * pt.v + 1], P[3 * pt.v + 2]];
    const u = Math.min(pt.eu, pt.ev), w = Math.max(pt.eu, pt.ev);
    const du = dist(plOther, u), dw = dist(plOther, w), s = du / (du - dw);
    return [P[3 * u] + (P[3 * w] - P[3 * u]) * s, P[3 * u + 1] + (P[3 * w + 1] - P[3 * u + 1]) * s, P[3 * u + 2] + (P[3 * w + 2] - P[3 * u + 2]) * s];
  };
  const withT = (pts, plOther) => pts.map((pt) => { const xyz = crossPoint(pt, plOther); return { pt, xyz, t: L[0] * xyz[0] + L[1] * xyz[1] + L[2] * xyz[2] }; }).sort((p, q) => p.t - q.t);
  const sb = withT(cb, pa), sa = withT(ca, pb);
  const lo = sa[0].t >= sb[0].t ? { e: sa[0], from: 'a' } : { e: sb[0], from: 'b' };
  const hi = sa[1].t <= sb[1].t ? { e: sa[1], from: 'a' } : { e: sb[1], from: 'b' };
  if (hi.e.t - lo.e.t <= 1e-9 * Math.hypot(L[0], L[1], L[2]) * tol * 1e6) return null;
  return [lo, hi];
}

// ------------------------------------------------------------------ constrained 2D triangulation of one triangle

class Fail extends Error {}

/**
 * @param {Map<number,number[]>} uv   point id -> [u,v]
 * @param {number[]} boundary         point ids, CCW, convex outline (triangle corners plus collinear points)
 * @param {number[]} inner            interior point ids
 * @param {number[][]} segs           constraint segments (point ids)
 */
function triangulate(uv, boundary, inner, segs, tol) {
  const orient = (a, b, c) => { const A = uv.get(a), B = uv.get(b), C = uv.get(c); return (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]); };
  let tris = [];
  // ear clipping of the outline (collinear boundary points make zero-area ears, those are skipped)
  const poly = boundary.slice();
  let guard = 0;
  while (poly.length > 3 && guard++ < 10000) {
    let cut = false;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[(i + poly.length - 1) % poly.length], c = poly[i], n = poly[(i + 1) % poly.length];
      if (orient(p, c, n) <= tol) continue;
      let inside = false;
      for (const q of poly) {
        if (q === p || q === c || q === n) continue;
        if (orient(p, c, q) >= -tol && orient(c, n, q) >= -tol && orient(n, p, q) >= -tol) { inside = true; break; }
      }
      if (inside) continue;
      tris.push([p, c, n]); poly.splice(i, 1); cut = true; break;
    }
    if (!cut) throw new Fail('outline');
  }
  if (poly.length === 3) { if (orient(poly[0], poly[1], poly[2]) <= tol) throw new Fail('outline'); tris.push([poly[0], poly[1], poly[2]]); }

  const alias = new Map();
  const find = (id) => alias.get(id) ?? id;
  const verts = new Set(boundary);
  for (const p of inner) {
    if (verts.has(p)) continue;
    const U = uv.get(p);
    let near = null;
    for (const v of verts) { const W = uv.get(v); if (Math.hypot(W[0] - U[0], W[1] - U[1]) <= Math.sqrt(tol) * 1e-3) { near = v; break; } }
    if (near !== null) { alias.set(p, near); continue; }
    // locate
    let hostIdx = -1, onEdge = -1, best = -Infinity;
    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i];
      const o = [orient(a, b, p), orient(b, c, p), orient(c, a, p)];
      const m = Math.min(o[0], o[1], o[2]);
      if (m >= -tol && m > best) { best = m; hostIdx = i; onEdge = m <= tol ? o.indexOf(m) : -1; }
    }
    if (hostIdx < 0) throw new Fail('locate');
    const [a, b, c] = tris[hostIdx];
    if (onEdge < 0) {
      tris.splice(hostIdx, 1, [a, b, p], [b, c, p], [c, a, p]);
    } else {
      const e = [[a, b], [b, c], [c, a]][onEdge], third = [c, a, b][onEdge];
      tris.splice(hostIdx, 1, [e[0], p, third], [p, e[1], third]);
      const nb = tris.findIndex((t) => t !== tris[hostIdx] && [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]].some(([x, y]) => x === e[1] && y === e[0]));
      if (nb >= 0) {
        const [x, y, z] = tris[nb];
        const k = [[x, y, z], [y, z, x], [z, x, y]].find(([s, u]) => s === e[1] && u === e[0]);
        tris.splice(nb, 1, [k[0], p, k[2]], [p, k[1], k[2]]);
      }
    }
    verts.add(p);
  }

  const constrained = new Set();
  const hasEdge = (a, b) => tris.some((t) => (t[0] === a && t[1] === b) || (t[1] === a && t[2] === b) || (t[2] === a && t[0] === b) || (t[0] === b && t[1] === a) || (t[1] === b && t[2] === a) || (t[2] === b && t[0] === a));
  const queue = [];
  for (const [p0, q0] of segs) { const p = find(p0), q = find(q0); if (p !== q) queue.push([p, q]); }
  while (queue.length) {
    const [p, q] = queue.pop();
    // a vertex lying on the segment splits it
    let split = null;
    const P0 = uv.get(p), Q0 = uv.get(q), dx = Q0[0] - P0[0], dy = Q0[1] - P0[1], len2 = dx * dx + dy * dy;
    for (const w of verts) {
      if (w === p || w === q) continue;
      const W = uv.get(w), s = ((W[0] - P0[0]) * dx + (W[1] - P0[1]) * dy) / len2;
      if (s > 1e-9 && s < 1 - 1e-9 && Math.abs(orient(p, q, w)) <= tol * 10) { split = w; break; }
    }
    if (split !== null) { queue.push([p, split], [split, q]); continue; }
    if (hasEdge(p, q)) { constrained.add(ekey(p, q)); continue; }
    // flip the edges that cross p-q
    let rounds = 0;
    for (;;) {
      if (++rounds > 2000) throw new Fail('flip');
      let crossing = null;
      for (let i = 0; i < tris.length && !crossing; i++) {
        const t = tris[i];
        for (let k = 0; k < 3; k++) {
          const a = t[k], b = t[(k + 1) % 3];
          if (a === p || a === q || b === p || b === q) continue;
          if (constrained.has(ekey(a, b))) { if (orient(p, q, a) * orient(p, q, b) < 0 && orient(a, b, p) * orient(a, b, q) < 0) throw new Fail('crossConstraint'); continue; }
          if (orient(p, q, a) * orient(p, q, b) < 0 && orient(a, b, p) * orient(a, b, q) < 0) { crossing = { i, a, b, c: t[(k + 2) % 3] }; break; }
        }
      }
      if (!crossing) break;
      // flip, or try other crossing edges first when this one is not convex
      const cands = [];
      for (let i = 0; i < tris.length; i++) {
        const t = tris[i];
        for (let k = 0; k < 3; k++) {
          const a = t[k], b = t[(k + 1) % 3];
          if (a === p || a === q || b === p || b === q || constrained.has(ekey(a, b))) continue;
          if (orient(p, q, a) * orient(p, q, b) < 0 && orient(a, b, p) * orient(a, b, q) < 0) cands.push({ i, a, b, c: t[(k + 2) % 3] });
        }
      }
      let flipped = false;
      for (const cd of cands) {
        const j = tris.findIndex((t) => (t[0] === cd.b && t[1] === cd.a) || (t[1] === cd.b && t[2] === cd.a) || (t[2] === cd.b && t[0] === cd.a));
        if (j < 0) continue;
        const t2 = tris[j]; const d = t2.find((x) => x !== cd.a && x !== cd.b);
        if (orient(cd.a, d, cd.c) > tol && orient(d, cd.b, cd.c) > tol) {
          const t1 = tris[cd.i];
          const hi = Math.max(cd.i, j), lo = Math.min(cd.i, j);
          tris.splice(hi, 1); tris.splice(lo, 1);
          tris.push([cd.a, d, cd.c], [d, cd.b, cd.c]);
          void t1; flipped = true; break;
        }
      }
      if (!flipped) throw new Fail('flip');
    }
    if (!hasEdge(p, q)) throw new Fail('edge');
    constrained.add(ekey(p, q));
  }
  return { tris, constrained, alias };
}

// ------------------------------------------------------------------ main

/**
 * @param {Float32Array|Float64Array} positions
 * @param {Uint32Array} indices
 * @returns {{ok:boolean, reason?:string, unchanged?:boolean, positions?:Float32Array, indices?:Uint32Array, pairs?:number, remaining?:number, droppedPatches?:number, volumeBefore?:number, volumeAfter?:number}}
 */
export function repairSelfIntersections(positions, indices, opts = {}) {
  const T = indices.length / 3, V0 = positions.length / 3;
  if (T > MAX_TRIS) return { ok: false, reason: 'tooBig' };
  const hit = findSelfIntersections(positions, indices, { maxPairs: MAX_HIT });
  if (hit.truncated || hit.triangles.length > MAX_HIT) return { ok: false, reason: 'tooMany' };
  if (!hit.triangles.length) return { ok: true, unchanged: true, pairs: 0, remaining: 0 };

  const P = [];
  for (let i = 0; i < positions.length; i++) P.push(positions[i]);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < V0; i++) for (let k = 0; k < 3; k++) { const x = P[3 * i + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; }
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const tol = 1e-9 * diag;

  // volume sign: all decisions below assume outward normals
  const volBefore = signedVolume(positions, indices);
  if (!(Math.abs(volBefore) > 1e-12 * diag * diag * diag)) return { ok: false, reason: 'notSolid' };
  const flip = volBefore < 0 ? -1 : 1;

  // ---- pairs among the hit triangles (sweep on x)
  // candidates: the hit triangles plus their vertex neighbours (folds between neighbours are not reported by the detector)
  const hitSet = new Uint8Array(T), vHit = new Uint8Array(V0);
  for (const t of hit.triangles) { hitSet[t] = 1; for (let k = 0; k < 3; k++) vHit[indices[3 * t + k]] = 1; }
  const hits = [];
  for (let t = 0; t < T; t++) if (hitSet[t] || vHit[indices[3 * t]] || vHit[indices[3 * t + 1]] || vHit[indices[3 * t + 2]]) hits.push(t);
  const bb = new Map();
  for (const t of hits) {
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, e = Infinity, f = -Infinity;
    for (let j = 0; j < 3; j++) { const v = 3 * indices[3 * t + j]; a = Math.min(a, P[v]); b = Math.max(b, P[v]); c = Math.min(c, P[v + 1]); d = Math.max(d, P[v + 1]); e = Math.min(e, P[v + 2]); f = Math.max(f, P[v + 2]); }
    bb.set(t, [a, b, c, d, e, f]);
  }
  hits.sort((p, q) => bb.get(p)[0] - bb.get(q)[0]);
  const newPts = []; // {xyz}
  const ptKey = new Map();
  const ptId = (xyz) => {
    const q = 1e-7 * diag;
    const key = Math.round(xyz[0] / q) + ',' + Math.round(xyz[1] / q) + ',' + Math.round(xyz[2] / q);
    let id = ptKey.get(key);
    if (id === undefined) { id = V0 + newPts.length; newPts.push(xyz); ptKey.set(key, id); }
    return id;
  };
  const edgePts = new Map();  // edge key -> Set(point ids)
  const interior = new Map(); // tri -> Set(point ids)
  const segsOf = new Map();   // tri -> [[p,q]]
  const addTo = (m, k, v) => { let s = m.get(k); if (!s) { s = new Set(); m.set(k, s); } s.add(v); };
  const addSeg = (t, p, q, other) => { let s = segsOf.get(t); if (!s) { s = []; segsOf.set(t, s); } s.push([p, q, other]); };
  const tripleId = new Map(); // three triangles meeting in one point: {t,a,b} -> point id, so all three triangles use the same vertex
  let pairs = 0, unsupported = 0;
  for (let i = 0; i < hits.length; i++) {
    const a = hits[i], A = bb.get(a);
    for (let j = i + 1; j < hits.length; j++) {
      const b = hits[j], B = bb.get(b);
      if (B[0] > A[1]) break;
      if (B[2] > A[3] || B[3] < A[2] || B[4] > A[5] || B[5] < A[4]) continue;
      const ia = [indices[3 * a], indices[3 * a + 1], indices[3 * a + 2]], ib = [indices[3 * b], indices[3 * b + 1], indices[3 * b + 2]];
      if (ia.filter((v) => ib.includes(v)).length > 1) continue; // sharing an edge: neighbours, not a crossing
      const seg = cutSegment(P, indices, a, b, 1e-9 * diag);
      if (!seg) continue;
      const ids = seg.map((end) => {
        const e = end.e.pt;
        if (e.v !== undefined) { addTo(interior, end.from === 'a' ? b : a, e.v); return e.v; }
        const id = ptId(end.e.xyz);
        addTo(edgePts, ekey(e.eu, e.ev), id);
        addTo(interior, end.from === 'a' ? b : a, id); // the point lies inside the other triangle
        return id;
      });
      if (ids[0] === ids[1]) { unsupported++; continue; }
      addSeg(a, ids[0], ids[1], b); addSeg(b, ids[0], ids[1], a);
      pairs++;
    }
  }
  if (!pairs) return { ok: false, reason: 'noCuts', pairs: 0 };

  // ---- triangles that share a split edge must be split too
  const edgeTris = new Map();
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) {
    const key = ekey(indices[3 * t + k], indices[3 * t + (k + 1) % 3]);
    if (!edgePts.has(key)) continue;
    let l = edgeTris.get(key); if (!l) { l = []; edgeTris.set(key, l); } l.push(t);
  }
  const affected = new Set([...segsOf.keys(), ...interior.keys()]);
  for (const l of edgeTris.values()) for (const t of l) affected.add(t);

  const coord = (id) => (id < V0 ? [P[3 * id], P[3 * id + 1], P[3 * id + 2]] : newPts[id - V0]);
  const outTris = [];     // flat [a,b,c, ...] of new triangles
  const constraint = new Set();
  const dropTri = new Uint8Array(T);
  try {
    for (const t of affected) {
      const c = [indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]];
      const pc = c.map(coord);
      const n = [(pc[1][1] - pc[0][1]) * (pc[2][2] - pc[0][2]) - (pc[1][2] - pc[0][2]) * (pc[2][1] - pc[0][1]), (pc[1][2] - pc[0][2]) * (pc[2][0] - pc[0][0]) - (pc[1][0] - pc[0][0]) * (pc[2][2] - pc[0][2]), (pc[1][0] - pc[0][0]) * (pc[2][1] - pc[0][1]) - (pc[1][1] - pc[0][1]) * (pc[2][0] - pc[0][0])];
      const ax = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
      const u = (ax + 1) % 3, v = (ax + 2) % 3, sgn = n[ax] >= 0 ? 1 : -1; // (u,v) is CCW when the normal points along +axis
      const uv = new Map();
      const place = (id) => { if (!uv.has(id)) { const q = coord(id); uv.set(id, [q[u], sgn * q[v]]); } };
      const boundary = [];
      for (let k = 0; k < 3; k++) {
        const a = c[k], b = c[(k + 1) % 3];
        place(a); boundary.push(a);
        const set = edgePts.get(ekey(a, b));
        if (set) {
          const A = coord(a), B = coord(b);
          const list = [...set].map((id) => { const q = coord(id); return { id, s: (q[0] - A[0]) * (B[0] - A[0]) + (q[1] - A[1]) * (B[1] - A[1]) + (q[2] - A[2]) * (B[2] - A[2]) }; }).sort((x, y) => x.s - y.s);
          for (const e of list) { place(e.id); if (e.id !== a && e.id !== b) boundary.push(e.id); }
        }
      }
      const inner = [...(interior.get(t) || [])].filter((id) => !boundary.includes(id));
      inner.forEach(place);
      let segs = (segsOf.get(t) || []).map((x) => x.slice());
      segs.forEach(([p, q]) => { place(p); place(q); });
      // cut lines that cross inside this triangle (folds, three surfaces meeting in a point): split both at the crossing
      for (let guard = 0; guard < 60; guard++) {
        let hitX = false;
        for (let i = 0; i < segs.length && !hitX; i++) for (let j = i + 1; j < segs.length && !hitX; j++) {
          const [p1, q1, o1] = segs[i], [p2, q2, o2] = segs[j];
          if (p1 === p2 || p1 === q2 || q1 === p2 || q1 === q2) continue;
          const P1 = uv.get(p1), Q1 = uv.get(q1), P2 = uv.get(p2), Q2 = uv.get(q2);
          const d1x = Q1[0] - P1[0], d1y = Q1[1] - P1[1], d2x = Q2[0] - P2[0], d2y = Q2[1] - P2[1];
          const den = d1x * d2y - d1y * d2x;
          if (Math.abs(den) < 1e-18) continue;
          const wx = P2[0] - P1[0], wy = P2[1] - P1[1];
          const sa = (wx * d2y - wy * d2x) / den, sb = (wx * d1y - wy * d1x) / den;
          if (!(sa > 1e-9 && sa < 1 - 1e-9 && sb > 1e-9 && sb < 1 - 1e-9)) continue;
          const key = [t, o1, o2].sort((x, y) => x - y).join(',');
          let id = tripleId.get(key);
          if (id === undefined) {
            const A3 = coord(p1), B3 = coord(q1);
            id = V0 + newPts.length; newPts.push([A3[0] + (B3[0] - A3[0]) * sa, A3[1] + (B3[1] - A3[1]) * sa, A3[2] + (B3[2] - A3[2]) * sa]);
            tripleId.set(key, id);
          }
          place(id); inner.push(id);
          segs.splice(j, 1, [p2, id, o2], [id, q2, o2]);
          segs.splice(i, 1, [p1, id, o1], [id, q1, o1]);
          hitX = true;
        }
        if (!hitX) break;
      }
      const area = Math.abs(n[ax]);
      const res = triangulate(uv, boundary, inner, segs, 1e-12 * area + 1e-300);
      dropTri[t] = 1;
      for (const tr of res.tris) outTris.push(tr[0], tr[1], tr[2]);
      for (const k of res.constrained) constraint.add(k);
    }
  } catch (e) {
    if (e instanceof Fail) return { ok: false, reason: 'split', detail: e.message, pairs };
    throw e;
  }
  void unsupported;

  // ---- assemble: kept original triangles plus new ones, over one position array
  const allPos = new Float64Array((V0 + newPts.length) * 3);
  for (let i = 0; i < V0 * 3; i++) allPos[i] = P[i];
  newPts.forEach((q, i) => { allPos[3 * (V0 + i)] = q[0]; allPos[3 * (V0 + i) + 1] = q[1]; allPos[3 * (V0 + i) + 2] = q[2]; });
  const tri = [];
  for (let t = 0; t < T; t++) if (!dropTri[t]) tri.push(indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]);
  for (let i = 0; i < outTris.length; i++) tri.push(outTris[i]);
  const N = tri.length / 3;

  // ---- patches: union-find across edges that are not cut curves
  const parent = new Int32Array(N); for (let i = 0; i < N; i++) parent[i] = i;
  const root = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const seen = new Map();
  for (let t = 0; t < N; t++) for (let k = 0; k < 3; k++) {
    const key = ekey(tri[3 * t + k], tri[3 * t + (k + 1) % 3]);
    if (constraint.has(key)) continue;
    const o = seen.get(key);
    if (o === undefined) seen.set(key, t); else { const a = root(o), b = root(t); if (a !== b) parent[a] = b; }
  }
  seen.clear();
  const best = new Map(); // patch -> {t, area}
  const triArea = (t) => {
    const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2];
    const ux = allPos[b] - allPos[a], uy = allPos[b + 1] - allPos[a + 1], uz = allPos[b + 2] - allPos[a + 2];
    const vx = allPos[c] - allPos[a], vy = allPos[c + 1] - allPos[a + 1], vz = allPos[c + 2] - allPos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    return { len: Math.hypot(nx, ny, nz), n: [nx, ny, nz], a, b, c };
  };
  for (let t = 0; t < N; t++) {
    const r = root(t), ar = triArea(t).len;
    const cur = best.get(r);
    if (!cur || ar > cur.area) best.set(r, { t, area: ar });
  }

  // ---- classify every patch: the point just outside of it must lie outside the whole solid
  const eps = 1e-5 * diag;
  const keepPatch = new Map();
  let dropped = 0, unsure = 0;
  const origI = indices instanceof Uint32Array ? indices : Uint32Array.from(indices);
  for (const [r, { t }] of best) {
    const g = triArea(t);
    if (g.len < 1e-300) { keepPatch.set(r, true); continue; }
    const cx = (allPos[g.a] + allPos[g.b] + allPos[g.c]) / 3, cy = (allPos[g.a + 1] + allPos[g.b + 1] + allPos[g.c + 1]) / 3, cz = (allPos[g.a + 2] + allPos[g.b + 2] + allPos[g.c + 2]) / 3;
    const s = eps / g.len * flip;
    const w = flip * winding(allPos, origI, cx + g.n[0] * s, cy + g.n[1] * s, cz + g.n[2] * s);
    if (w > 0.25 && w < 0.75) unsure++;
    const keep = w < 0.5;
    keepPatch.set(r, keep);
    if (!keep) dropped++;
  }
  if (unsure) return { ok: false, reason: 'unsure', pairs };

  // ---- build the result
  const remap = new Int32Array(allPos.length / 3).fill(-1);
  const outP = [], outI = [];
  for (let t = 0; t < N; t++) {
    if (!keepPatch.get(root(t))) continue;
    for (let k = 0; k < 3; k++) {
      const id = tri[3 * t + k];
      if (remap[id] < 0) { remap[id] = outP.length / 3; outP.push(allPos[3 * id], allPos[3 * id + 1], allPos[3 * id + 2]); }
      outI.push(remap[id]);
    }
  }
  // drop collapsed triangles that the split may have left and check that the surface is closed
  const finalI = [];
  for (let t = 0; t < outI.length; t += 3) if (outI[t] !== outI[t + 1] && outI[t + 1] !== outI[t + 2] && outI[t] !== outI[t + 2]) finalI.push(outI[t], outI[t + 1], outI[t + 2]);
  const dir = new Map();
  for (let t = 0; t < finalI.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = finalI[t + k], b = finalI[t + (k + 1) % 3];
    const key = a * 4294967296 + b;
    dir.set(key, (dir.get(key) || 0) + 1);
  }
  const badEdges = [];
  for (const [key, n] of dir) {
    const a = Math.floor(key / 4294967296), b = key - a * 4294967296;
    if (n !== 1 || dir.get(b * 4294967296 + a) !== 1) badEdges.push([a, b, n, dir.get(b * 4294967296 + a) || 0]);
  }
  if (badEdges.length) return { ok: false, reason: 'notClosed', pairs, bad: badEdges.length, sample: badEdges.slice(0, 6).map(([a, b, n, m]) => [n, m, [0, 1, 2].map((k) => +outP[3 * a + k].toFixed(3)), [0, 1, 2].map((k) => +outP[3 * b + k].toFixed(3))]) };
  const outPos = Float32Array.from(outP), outIdx = Uint32Array.from(finalI);
  const remaining = findSelfIntersections(outPos, outIdx, { maxPairs: 5000 });
  const volAfter = signedVolume(outPos, outIdx);
  // a repair must not change the solid much: guards against dropping the wrong side
  if (volAfter * flip <= 0 || Math.abs(volAfter - volBefore) > 0.5 * Math.abs(volBefore)) return { ok: false, reason: 'volume', pairs };
  return { ok: true, positions: outPos, indices: outIdx, pairs, remaining: remaining.triangles.length, droppedPatches: dropped, volumeBefore: Math.abs(volBefore), volumeAfter: Math.abs(volAfter) };
}
