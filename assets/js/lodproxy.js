// Coarse stand-in for very dense meshes: shown while the user drags the view, the full mesh returns when he lets go.
// Vertex clustering on a grid (pure typed arrays), so building it takes a fraction of a second even for millions of triangles.

/** @returns {{positions:Float32Array, indices:Uint32Array}|null} */
export function buildProxy(positions, index, targetTris = 60000) {
  const nv = positions.length / 3;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { const x = positions[i + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; }
  const ext = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
  const longest = Math.max(ext[0], ext[1], ext[2]);
  if (!(longest > 0)) return null;
  const cellId = new Float64Array(nv);
  const clusterOf = (cell) => {
    const n = [0, 1, 2].map((k) => Math.max(1, Math.min(2048, Math.ceil(ext[k] / cell))));
    for (let v = 0; v < nv; v++) {
      const x = Math.min(n[0] - 1, Math.floor((positions[3 * v] - mn[0]) / cell)), y = Math.min(n[1] - 1, Math.floor((positions[3 * v + 1] - mn[1]) / cell)), z = Math.min(n[2] - 1, Math.floor((positions[3 * v + 2] - mn[2]) / cell));
      cellId[v] = (z * n[1] + y) * n[0] + x;
    }
    const m = new Map();
    for (let v = 0; v < nv; v++) if (!m.has(cellId[v])) m.set(cellId[v], m.size);
    return m;
  };
  // pick the cell size so that roughly targetTris / 2 clusters remain (a closed surface has about twice as many triangles as vertices)
  let cell = longest / Math.cbrt(Math.max(8, targetTris));
  let map = clusterOf(cell);
  for (let round = 0; round < 3; round++) {
    const ratio = map.size / (targetTris / 2);
    if (ratio > 0.7 && ratio < 1.4) break;
    cell *= Math.sqrt(ratio);
    map = clusterOf(cell);
  }
  const cnt = map.size, sum = new Float64Array(cnt * 3), num = new Uint32Array(cnt), cid = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) {
    const c = map.get(cellId[v]); cid[v] = c; num[c]++;
    sum[3 * c] += positions[3 * v]; sum[3 * c + 1] += positions[3 * v + 1]; sum[3 * c + 2] += positions[3 * v + 2];
  }
  const outP = new Float32Array(cnt * 3);
  for (let c = 0; c < cnt; c++) { outP[3 * c] = sum[3 * c] / num[c]; outP[3 * c + 1] = sum[3 * c + 1] / num[c]; outP[3 * c + 2] = sum[3 * c + 2] / num[c]; }
  const T = (index ? index.length : nv) / 3, tri = [];
  for (let t = 0; t < T; t++) {
    const a = cid[index ? index[3 * t] : 3 * t], b = cid[index ? index[3 * t + 1] : 3 * t + 1], c = cid[index ? index[3 * t + 2] : 3 * t + 2];
    if (a !== b && b !== c && a !== c) tri.push(a, b, c);
  }
  return tri.length ? { positions: outP, indices: Uint32Array.from(tri), cid, count: cnt } : null;
}

/** Average per-vertex colours into the proxy's vertices (the materials use vertex colours, without them the proxy would be drawn black). */
export function proxyColors(cid, count, colors, itemSize = 3) {
  const scale = colors instanceof Uint8Array ? 1 / 255 : colors instanceof Uint16Array ? 1 / 65535 : 1;
  const sum = new Float64Array(count * 3), num = new Uint32Array(count);
  for (let v = 0; v < cid.length; v++) { const c = cid[v]; num[c]++; for (let k = 0; k < 3; k++) sum[3 * c + k] += colors[itemSize * v + k] * scale; }
  const out = new Float32Array(count * 3);
  for (let c = 0; c < count; c++) for (let k = 0; k < 3; k++) out[3 * c + k] = num[c] ? sum[3 * c + k] / num[c] : 0;
  return out;
}
