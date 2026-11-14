/**
 * splitsection.js – the actual cross-section of the mesh on ANY plane n·p = d, as outline segments in the plane's own 2D frame.
 * Pure JS (no DOM, no three.js). Used for the "Schnittbild" next to the cut controls: it shows what the cut will look like.
 */

/**
 * @param {ArrayLike<number>} pos flat xyz (Y-up mm)
 * @param {ArrayLike<number>|null} idx triangle indices (null = unindexed)
 * @param {number[]} n unit plane normal, {number} d offset
 * @param {{u:number[], v:number[]}} B in-plane axes (orthonormal, both ⟂ n)
 * @returns {{segs:Float32Array, area:number, count:number}} segs = x1,y1,x2,y2 ... in (u,v) mm; area = enclosed material area (mm²)
 */
export function sectionOutline(pos, idx, n, d, B) {
  const tri = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);
  const out = [];
  let area2 = 0;
  const P = new Float64Array(9), S = new Float64Array(3);
  for (let t = 0; t < tri; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx[t * 3 + k] : t * 3 + k;
      const x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
      P[k * 3] = x; P[k * 3 + 1] = y; P[k * 3 + 2] = z;
      S[k] = n[0] * x + n[1] * y + n[2] * z - d;
    }
    const a = S[0] >= 0, b = S[1] >= 0, c = S[2] >= 0;
    if (a === b && b === c) continue;
    const pts = [];
    const edge = (i, j) => {
      const k = S[i] / (S[i] - S[j]);
      const x = P[i * 3] + k * (P[j * 3] - P[i * 3]), y = P[i * 3 + 1] + k * (P[j * 3 + 1] - P[i * 3 + 1]), z = P[i * 3 + 2] + k * (P[j * 3 + 2] - P[i * 3 + 2]);
      pts.push(x * B.u[0] + y * B.u[1] + z * B.u[2], x * B.v[0] + y * B.v[1] + z * B.v[2]);
    };
    if (a !== b) edge(0, 1);
    if (b !== c) edge(1, 2);
    if (pts.length < 4 && c !== a) edge(2, 0);
    if (pts.length < 4) continue;
    // outward direction of the triangle (CCW winding) in the plane frame -> travel direction keeps the material on the left
    const e1 = [P[3] - P[0], P[4] - P[1], P[5] - P[2]], e2 = [P[6] - P[0], P[7] - P[1], P[8] - P[2]];
    const tn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const ou = tn[0] * B.u[0] + tn[1] * B.u[1] + tn[2] * B.u[2], ov = tn[0] * B.v[0] + tn[1] * B.v[1] + tn[2] * B.v[2];
    let [px, py, qx, qy] = pts;
    if ((qx - px) * -ov + (qy - py) * ou < 0) { [px, py, qx, qy] = [qx, qy, px, py]; }
    out.push(px, py, qx, qy);
    area2 += px * qy - qx * py;
  }
  return { segs: Float32Array.from(out), area: Math.abs(area2) / 2, count: out.length / 4 };
}

/** extent of the whole mesh projected on the frame axes: fixed drawing bounds so the picture does not jump while the plane slides */
export function projectedBounds(pos, B) {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const u = pos[i] * B.u[0] + pos[i + 1] * B.u[1] + pos[i + 2] * B.u[2];
    const v = pos[i] * B.v[0] + pos[i + 1] * B.v[1] + pos[i + 2] * B.v[2];
    if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
  }
  return { u0, u1, v0, v1 };
}
