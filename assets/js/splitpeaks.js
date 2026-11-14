/**
 * splitpeaks.js – "which parts stand on the body?" for ANY model, from the merge structure of the voxel solid along one axis direction.
 * Sweep a plane from the top of the model downwards (and from the bottom upwards). A PART is a piece of material that
 *   - merges with a bigger piece (a cabin and a bow rim meeting on the deck, a chimney meeting a sloped roof), or
 *   - suddenly widens into a plate (a chimney standing on a flat roof)
 * at some height; its base is that height. Parts inside parts are reported separately (chimney first, then roof+cabin).
 * Pure JS, works on the voxel solid of splitparts.voxelize/envelope.
 */

/**
 * @returns {Array<{n:number[], d:number, height:number, volume:number, axis:number, sign:number}>}
 *   the part is the material with n·p >= d that hangs together; volume in mm3, height in mm above the plane
 */
export function mergePeaks(vox, axis, sign, { minVolFrac = 0.008, minHeightFrac = 0.06, stepRatio = 1.8 } = {}) {
  const { nx, ny, nz, vs, origin, solid } = vox;
  const dims = [nx, ny, nz], L = dims[axis], total = nx * ny * nz, stride = [1, nx, nx * ny];
  let all = 0; for (let i = 0; i < total; i++) if (solid[i]) all++;
  if (!all) return [];
  const parent = new Int32Array(total).fill(-1);
  const vol = new Float64Array(total), top = new Float64Array(total), cnt = new Float64Array(total);
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const o = [(axis + 1) % 3, (axis + 2) % 3];
  const coordOf = (i) => [i % nx, ((i / nx) | 0) % ny, (i / (nx * ny)) | 0];
  const peaks = [];
  let live = [];
  for (let k = 0; k < L; k++) {
    const a = sign > 0 ? L - 1 - k : k;
    const fresh = [];
    for (let q = 0; q < dims[o[1]]; q++) for (let p = 0; p < dims[o[0]]; p++) {
      const c = [0, 0, 0]; c[axis] = a; c[o[0]] = p; c[o[1]] = q;
      const i = c[0] + c[1] * nx + c[2] * nx * ny;
      if (solid[i]) fresh.push(i);
    }
    if (!fresh.length) continue;
    const snap = live.map((r) => ({ r, vol: vol[r], top: top[r], cnt: cnt[r] }));
    for (const r of live) cnt[r] = 0;
    for (const i of fresh) { parent[i] = i; vol[i] = 1; top[i] = k; cnt[i] = 1; }
    for (const i of fresh) {
      const c = coordOf(i);
      for (let ax = 0; ax < 3; ax++) for (const dlt of [-1, 1]) {
        if (c[ax] + dlt < 0 || c[ax] + dlt >= dims[ax]) continue;
        const j = i + dlt * stride[ax];
        if (parent[j] < 0) continue;
        const ra = find(i), rb = find(j); if (ra === rb) continue;
        parent[rb] = ra; vol[ra] += vol[rb]; cnt[ra] += cnt[rb]; top[ra] = Math.min(top[ra], top[rb]);
      }
    }
    // group the old pieces by what they became; the new layer cells of a group form the "plate" they joined
    const groups = new Map();
    for (const s of snap) { const g = find(s.r); (groups.get(g) || groups.set(g, { olds: [], plate: 0 }).get(g)).olds.push(s); }
    for (const i of fresh) { const g = find(i); const e = groups.get(g); if (e) e.plate++; }
    for (const { olds, plate } of groups.values()) {
      let main = -1, mv = plate; // the biggest participant is the body, everything else is a part
      olds.forEach((s, ix) => { if (s.vol > mv) { mv = s.vol; main = ix; } });
      olds.forEach((s, ix) => {
        // a piece that only grows by a normal amount is not a part; a merge or a sudden widening is.
        // The biggest piece counts too when it suddenly widens (a cabin standing on a deck): then it is a part of the wider body below.
        const widens = plate >= stepRatio * Math.max(1, s.cnt);
        const merging = ix === main ? widens : (olds.length > 1 || widens);
        if (!merging) return;
        const height = (k - s.top) * vs;
        const base = sign > 0 ? origin[axis] + (a + 1) * vs : -(origin[axis] + a * vs);
        const n = [0, 0, 0]; n[axis] = sign;
        peaks.push({ n, d: base, height, volume: s.vol * vs ** 3, axis, sign });
      });
    }
    const set = new Set(); for (const i of fresh) set.add(find(i)); for (const s of snap) set.add(find(s.r));
    live = [...set];
  }
  const extent = L * vs, totVol = all * vs ** 3;
  return peaks.filter((p) => p.volume >= minVolFrac * totVol && p.height >= minHeightFrac * extent).sort((x, y) => y.volume - x.volume);
}

/** all six axis directions */
export function allPeaks(vox, opts) {
  const out = [];
  for (let axis = 0; axis < 3; axis++) for (const sign of [1, -1]) out.push(...mergePeaks(vox, axis, sign, opts));
  return out;
}
