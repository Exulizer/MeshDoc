/**
 * weld.js - merges vertices that lie within a tolerance (pure typed arrays, usable inside Web Workers).
 * Accepts indexed or non-indexed triangle data and always returns an indexed mesh without collapsed triangles.
 */
export function weldMesh(positions, indices, tol = 1e-4) {
  const n = positions.length / 3;
  const inv = 1 / tol;
  const size = 1 << Math.ceil(Math.log2(Math.max(16, n * 2)));
  const mask = size - 1;
  const table = new Int32Array(size).fill(-1);
  const q = new Int32Array(n * 3);
  const remap = new Uint32Array(n);
  const outPos = new Float32Array(n * 3);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const qx = Math.round(positions[3 * i] * inv), qy = Math.round(positions[3 * i + 1] * inv), qz = Math.round(positions[3 * i + 2] * inv);
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
    for (;;) {
      const v = table[h];
      if (v < 0) {
        table[h] = m; q[3 * m] = qx; q[3 * m + 1] = qy; q[3 * m + 2] = qz;
        outPos[3 * m] = positions[3 * i]; outPos[3 * m + 1] = positions[3 * i + 1]; outPos[3 * m + 2] = positions[3 * i + 2];
        remap[i] = m++;
        break;
      }
      if (q[3 * v] === qx && q[3 * v + 1] === qy && q[3 * v + 2] === qz) { remap[i] = v; break; }
      h = (h + 1) & mask;
    }
  }
  const T = indices ? indices.length / 3 : n / 3;
  const out = new Uint32Array(T * 3);
  let t2 = 0;
  for (let t = 0; t < T; t++) {
    const a = remap[indices ? indices[3 * t] : 3 * t], b = remap[indices ? indices[3 * t + 1] : 3 * t + 1], c = remap[indices ? indices[3 * t + 2] : 3 * t + 2];
    if (a === b || b === c || a === c) continue;
    out[3 * t2] = a; out[3 * t2 + 1] = b; out[3 * t2 + 2] = c; t2++;
  }
  return { positions: outPos.slice(0, m * 3), indices: out.slice(0, t2 * 3) };
}
