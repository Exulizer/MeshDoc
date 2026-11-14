/**
 * pockets.js - finds and levels engraved recesses (lettering, logos, shallow pockets) below a flat surface.
 * Pure typed arrays, no three.js (usable in workers and node tests). Works on a WELDED, indexed mesh.
 *
 * A "pocket" is a connected set of triangles that dips below the chosen plane, is closed off by a rim that lies
 * exactly in that plane, and is shallow and small enough. Leveling moves every pocket vertex that lies below the
 * plane onto it; after a weld the floor merges with the rim and the wall triangles collapse, so the surface becomes
 * flush and stays a closed manifold.
 */

/** Signed volume of a closed triangle mesh (negative = triangles face inward). */
export function signedVolume(positions, indices) {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2];
    v += (positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1])
        - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c])
        + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])) / 6;
  }
  return v;
}

/**
 * @param {Float32Array} positions
 * @param {Uint32Array} indices
 * @param {{point:number[], normal:number[]}} plane  normal points OUT of the material
 * @param {{maxDepth?:number, maxSize?:number, eps?:number}} [opts]
 * @returns {{pockets: Array<{id:number, triangles:Int32Array, vertices:Int32Array, depth:number, size:number}>, eps:number}}
 */
export function findPockets(positions, indices, plane, opts = {}) {
  const V = positions.length / 3, T = indices.length / 3;
  const eps = opts.eps ?? 0.01;
  const maxDepth = opts.maxDepth ?? 3;
  const maxSize = opts.maxSize ?? Infinity;
  const nl = Math.hypot(...plane.normal) || 1;
  const n = plane.normal.map((x) => x / nl), p0 = plane.point;

  const d = new Float32Array(V);
  for (let i = 0; i < V; i++) d[i] = (positions[3 * i] - p0[0]) * n[0] + (positions[3 * i + 1] - p0[1]) * n[1] + (positions[3 * i + 2] - p0[2]) * n[2];

  const below = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    const a = indices[3 * t], b = indices[3 * t + 1], c = indices[3 * t + 2];
    if (Math.min(d[a], d[b], d[c]) < -eps) below[t] = 1;
  }

  // Edge -> the two triangles that share it
  const first = new Map(), second = new Map();
  const key = (a, b) => (a < b ? a * V + b : b * V + a);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const kk = key(indices[3 * t + k], indices[3 * t + (k + 1) % 3]);
      if (!first.has(kk)) first.set(kk, t); else if (!second.has(kk)) second.set(kk, t);
    }
  }
  const other = (kk, t) => { const a = first.get(kk), b = second.get(kk); return a === t ? (b === undefined ? -1 : b) : a; };

  const comp = new Int32Array(T).fill(-1);
  const pockets = [];
  const stack = [];
  for (let s = 0; s < T; s++) {
    if (!below[s] || comp[s] >= 0) continue;
    const id = pockets.length;
    const tris = [];
    comp[s] = id; stack.push(s);
    while (stack.length) {
      const t = stack.pop();
      tris.push(t);
      for (let k = 0; k < 3; k++) {
        const o = other(key(indices[3 * t + k], indices[3 * t + (k + 1) % 3]), t);
        if (o >= 0 && below[o] && comp[o] < 0) { comp[o] = id; stack.push(o); }
      }
    }
    // Validate this component
    let ok = true, depth = 0;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    const verts = new Set();
    for (const t of tris) {
      for (let k = 0; k < 3 && ok; k++) {
        const v = indices[3 * t + k];
        if (d[v] > eps) ok = false;                       // something pokes above the plane: not a pure recess
        if (d[v] < -depth) depth = -d[v];
        verts.add(v);
        for (let c = 0; c < 3; c++) { const x = positions[3 * v + c]; if (x < mn[c]) mn[c] = x; if (x > mx[c]) mx[c] = x; }
        // rim check: every edge to a triangle outside the pocket must lie in the plane
        const a = v, b = indices[3 * t + (k + 1) % 3];
        const o = other(key(a, b), t);
        if (o < 0) ok = false;                            // open edge: not a sealed pocket
        else if (comp[o] !== id && (Math.abs(d[a]) > eps || Math.abs(d[b]) > eps)) ok = false;
      }
      if (!ok) break;
    }
    if (!ok || depth > maxDepth + eps) continue;
    const size = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
    if (size > maxSize) continue;
    pockets.push({ id: pockets.length, triangles: Int32Array.from(tris), vertices: Int32Array.from(verts), depth, size });
    // keep component ids dense for later lookups
    for (const t of tris) comp[t] = pockets.length - 1;
  }
  return { pockets, eps };
}

/** Returns a copy of the positions in which every pocket vertex below the plane is moved onto it. */
export function levelPockets(positions, pockets, plane, eps = 0.01) {
  const nl = Math.hypot(...plane.normal) || 1;
  const n = plane.normal.map((x) => x / nl), p0 = plane.point;
  const out = Float32Array.from(positions);
  for (const pk of pockets) {
    for (const v of pk.vertices) {
      const dd = (out[3 * v] - p0[0]) * n[0] + (out[3 * v + 1] - p0[1]) * n[1] + (out[3 * v + 2] - p0[2]) * n[2];
      if (dd < -eps) { out[3 * v] -= n[0] * dd; out[3 * v + 1] -= n[1] * dd; out[3 * v + 2] -= n[2] * dd; }
    }
  }
  return out;
}
