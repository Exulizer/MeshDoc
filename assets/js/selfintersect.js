/**
 * selfintersect.js - finds triangles that pierce other triangles of the same mesh (self-intersections).
 * Pure typed arrays, no three.js, so it runs in a Web Worker or in node tests.
 *
 * Method: uniform grid over triangle bounding boxes, then edge-vs-triangle tests in both directions
 * (Moeller-Trumbore; hits exactly on the other triangle's edge count, hits at the segment ends do not). Triangles that share a vertex are skipped, so folds between
 * neighbouring triangles and exactly coplanar overlaps are NOT reported. The mesh must be welded (shared
 * vertex indices), otherwise every seam would be judged as "no shared vertex".
 */

function segTri(ox, oy, oz, dx, dy, dz, a, b, c, P) {
  const e1x = P[3 * b] - P[3 * a], e1y = P[3 * b + 1] - P[3 * a + 1], e1z = P[3 * b + 2] - P[3 * a + 2];
  const e2x = P[3 * c] - P[3 * a], e2y = P[3 * c + 1] - P[3 * a + 1], e2z = P[3 * c + 2] - P[3 * a + 2];
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-18) return false;
  const inv = 1 / det;
  const tx = ox - P[3 * a], ty = oy - P[3 * a + 1], tz = oz - P[3 * a + 2];
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-9 || u > 1 + 1e-9) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-9 || u + v > 1 + 1e-9) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 1e-6 && t < 1 - 1e-6;
}

function edgesPierce(P, I, ta, tb) {
  const a0 = I[3 * ta], a1 = I[3 * ta + 1], a2 = I[3 * ta + 2];
  const b0 = I[3 * tb], b1 = I[3 * tb + 1], b2 = I[3 * tb + 2];
  const ea = [a0, a1, a1, a2, a2, a0];
  for (let k = 0; k < 6; k += 2) {
    const p = ea[k], q = ea[k + 1];
    if (segTri(P[3 * p], P[3 * p + 1], P[3 * p + 2], P[3 * q] - P[3 * p], P[3 * q + 1] - P[3 * p + 1], P[3 * q + 2] - P[3 * p + 2], b0, b1, b2, P)) return true;
  }
  const eb = [b0, b1, b1, b2, b2, b0];
  for (let k = 0; k < 6; k += 2) {
    const p = eb[k], q = eb[k + 1];
    if (segTri(P[3 * p], P[3 * p + 1], P[3 * p + 2], P[3 * q] - P[3 * p], P[3 * q + 1] - P[3 * p + 1], P[3 * q + 2] - P[3 * p + 2], a0, a1, a2, P)) return true;
  }
  return false;
}

/**
 * @param {Float32Array|number[]} positions xyz per vertex
 * @param {Uint32Array|number[]} indices three vertex indices per triangle
 * @param {{maxPairs?:number, maxTests?:number, onProgress?:(fraction:number)=>void, shouldAbort?:()=>boolean}} [opts]
 * @returns {{triangles:Uint32Array, pairCount:number, truncated:boolean}} triangles = unique triangle numbers involved
 */
export function findSelfIntersections(positions, indices, opts = {}) {
  const maxPairs = opts.maxPairs ?? 5000;
  const maxTests = opts.maxTests ?? 60e6; // budget of triangle pairs actually tested, protects against degenerate dense meshes
  let tests = 0;
  const T = indices.length / 3, V = positions.length / 3;
  if (T < 2) return { triangles: new Uint32Array(0), pairCount: 0, truncated: false };

  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < V; i++) for (let k = 0; k < 3; k++) {
    const x = positions[3 * i + k];
    if (x < mn[k]) mn[k] = x;
    if (x > mx[k]) mx[k] = x;
  }
  // Cell size from the mean edge length, bounded so the grid stays at most ~256 cells per axis
  let edgeSum = 0;
  const step = Math.max(1, Math.floor(T / 5000));
  let edgeN = 0;
  for (let t = 0; t < T; t += step) {
    const a = indices[3 * t], b = indices[3 * t + 1];
    edgeSum += Math.hypot(positions[3 * a] - positions[3 * b], positions[3 * a + 1] - positions[3 * b + 1], positions[3 * a + 2] - positions[3 * b + 2]);
    edgeN++;
  }
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const cell = Math.max((edgeSum / edgeN) * 2, diag / 256, 1e-9);
  const K = 512;
  const cellOf = (x, k) => Math.max(0, Math.min(K - 1, Math.floor((x - mn[k]) / cell)));

  const cells = new Map();
  const lo = new Int32Array(T * 3), hi = new Int32Array(T * 3);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      let a = Infinity, b = -Infinity;
      for (let j = 0; j < 3; j++) { const x = positions[3 * indices[3 * t + j] + k]; if (x < a) a = x; if (x > b) b = x; }
      lo[3 * t + k] = cellOf(a, k); hi[3 * t + k] = cellOf(b, k);
    }
    for (let z = lo[3 * t + 2]; z <= hi[3 * t + 2]; z++) for (let y = lo[3 * t + 1]; y <= hi[3 * t + 1]; y++) for (let x = lo[3 * t]; x <= hi[3 * t]; x++) {
      const key = x + y * K + z * K * K;
      let list = cells.get(key);
      if (!list) { list = []; cells.set(key, list); }
      list.push(t);
    }
  }

  const stamp = new Int32Array(T).fill(-1);
  const hit = new Uint8Array(T);
  let pairCount = 0, truncated = false;
  for (let a = 0; a < T && !truncated; a++) {
    if ((a & 2047) === 0) {
      if (opts.shouldAbort && opts.shouldAbort()) { truncated = true; break; }
      if (opts.onProgress) opts.onProgress(a / T);
    }
    const a0 = indices[3 * a], a1 = indices[3 * a + 1], a2 = indices[3 * a + 2];
    for (let z = lo[3 * a + 2]; z <= hi[3 * a + 2] && !truncated; z++) for (let y = lo[3 * a + 1]; y <= hi[3 * a + 1] && !truncated; y++) for (let x = lo[3 * a]; x <= hi[3 * a]; x++) {
      const list = cells.get(x + y * K + z * K * K);
      if (!list) continue;
      for (let n = 0; n < list.length; n++) {
        const b = list[n];
        if (b <= a || stamp[b] === a) continue;
        stamp[b] = a;
        const b0 = indices[3 * b], b1 = indices[3 * b + 1], b2 = indices[3 * b + 2];
        if (a0 === b0 || a0 === b1 || a0 === b2 || a1 === b0 || a1 === b1 || a1 === b2 || a2 === b0 || a2 === b1 || a2 === b2) continue;
        if (++tests > maxTests) { truncated = true; break; }
        if (edgesPierce(positions, indices, a, b)) {
          hit[a] = 1; hit[b] = 1; pairCount++;
          if (pairCount >= maxPairs) { truncated = true; break; }
        }
      }
    }
  }
  const out = [];
  for (let t = 0; t < T; t++) if (hit[t]) out.push(t);
  return { triangles: Uint32Array.from(out), pairCount, truncated };
}
