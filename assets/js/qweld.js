// Vertex identity by rounding to 0.1 µm (the same rule the analyzer uses), but with typed arrays and an
// open-addressing hash instead of millions of string keys: a few MB instead of GB on big models.
export function quantizeIds(pos, precision = 1e4) {
  const n = (pos.length / 3) | 0;
  let size = 1; while (size < n * 2) size <<= 1;
  const mask = size - 1;
  const table = new Int32Array(size).fill(-1);
  const ids = new Int32Array(n);
  const rep = new Int32Array(n);       // first vertex of every unique id
  let count = 0;
  for (let i = 0; i < n; i++) {
    const qx = Math.round(pos[3 * i] * precision), qy = Math.round(pos[3 * i + 1] * precision), qz = Math.round(pos[3 * i + 2] * precision);
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
    for (;;) {
      const t = table[h];
      if (t < 0) { table[h] = count; rep[count] = i; ids[i] = count; count++; break; }
      const r = rep[t];
      if (Math.round(pos[3 * r] * precision) === qx && Math.round(pos[3 * r + 1] * precision) === qy && Math.round(pos[3 * r + 2] * precision) === qz) { ids[i] = t; break; }
      h = (h + 1) & mask;
    }
  }
  return { ids, rep: rep.subarray(0, count), count };
}
