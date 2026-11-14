/**
 * splitdetect.js – finds sensible places to cut a model into separately printable parts.
 * Pure JS (no three.js, no wasm): works on flat position / index arrays in MeshDoc's Y-up space (mm).
 *
 * Idea: slice the closed mesh with many planes along one axis and record the cross-section AREA per slice.
 *   - "step"  : the area changes abruptly (chimney on a roof, tower on a base) -> the thin side is an appendage
 *   - "neck"  : the area has a pronounced local minimum (waist, handle root, stem) -> small contact surface
 * Both give cuts with a SMALL interface, which is where a joint is easy and the seam is least visible.
 * Only axis-aligned planes are searched (alpha). Everything returned is a suggestion, never applied automatically.
 */

export const AXIS_NAMES = ['x', 'y', 'z'];

/** (u, v, h) axes of the slicing frame – cyclic permutations of (x, y, z), so orientation is preserved. */
const FRAME = [[1, 2, 0], [2, 0, 1], [0, 1, 2]]; // h = x -> (y,z) ; h = y -> (z,x) ; h = z -> (x,y)

/**
 * Cross-section area for N equally spaced slices along `axis`.
 * @param {ArrayLike<number>} pos flat xyz
 * @param {ArrayLike<number>|null} idx triangle indices (null = unindexed)
 * @returns {{axis:number, lo:number, hi:number, dz:number, n:number, area:Float64Array, volume:number}}
 */
export function sectionProfile(pos, idx, axis, N = 200) {
  const [U, V, H] = FRAME[axis];
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);
  let lo = Infinity, hi = -Infinity;
  const nv = pos.length / 3;
  for (let i = 0; i < nv; i++) { const h = pos[i * 3 + H]; if (h < lo) lo = h; if (h > hi) hi = h; }
  const span = hi - lo;
  const area = new Float64Array(N);
  if (!(span > 1e-9)) return { axis, lo, hi, dz: 0, n: N, area, volume: 0 };
  const dz = span / N;
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);

  for (let t = 0; t < triCount; t++) {
    const a = vi(t, 0), b = vi(t, 1), c = vi(t, 2);
    const au = pos[a * 3 + U], av = pos[a * 3 + V], ah = pos[a * 3 + H];
    const bu = pos[b * 3 + U], bv = pos[b * 3 + V], bh = pos[b * 3 + H];
    const cu = pos[c * 3 + U], cv = pos[c * 3 + V], ch = pos[c * 3 + H];
    const hmin = Math.min(ah, bh, ch), hmax = Math.max(ah, bh, ch);
    if (hmax === hmin) continue; // parallel to the slicing planes: contributes no boundary
    // outward normal in-plane components (u,v) of the triangle
    const e1u = bu - au, e1v = bv - av, e1h = bh - ah, e2u = cu - au, e2v = cv - av, e2h = ch - ah;
    const nu = e1v * e2h - e1h * e2v;
    const nvv = e1h * e2u - e1u * e2h;
    if (nu === 0 && nvv === 0) continue;
    // travel direction so that the interior lies on the left:  d = (-n_v, n_u)
    const du = -nvv, dv = nu;
    const i0 = Math.max(0, Math.ceil((hmin - lo) / dz - 0.5));
    const i1 = Math.min(N - 1, Math.floor((hmax - lo) / dz - 0.5));
    for (let i = i0; i <= i1; i++) {
      const h = lo + (i + 0.5) * dz;
      // classify with a consistent rule (>= h counts as above) so shared vertices are not counted twice
      const sa = ah >= h, sb = bh >= h, sc = ch >= h;
      if (sa === sb && sb === sc) continue;
      let pu, pv, qu, qv, n = 0;
      const pts = [];
      if (sa !== sb) { const k = (h - ah) / (bh - ah); pts.push(au + k * (bu - au), av + k * (bv - av)); n++; }
      if (sb !== sc) { const k = (h - bh) / (ch - bh); pts.push(bu + k * (cu - bu), bv + k * (cv - bv)); n++; }
      if (n < 2 && sc !== sa) { const k = (h - ch) / (ah - ch); pts.push(cu + k * (au - cu), cv + k * (av - cv)); n++; }
      if (n < 2) continue;
      pu = pts[0]; pv = pts[1]; qu = pts[2]; qv = pts[3];
      if ((qu - pu) * du + (qv - pv) * dv < 0) { const tu = pu, tv = pv; pu = qu; pv = qv; qu = tu; qv = tv; }
      area[i] += 0.5 * (pu * qv - qu * pv);
    }
  }
  let volume = 0;
  for (let i = 0; i < N; i++) volume += area[i] * dz;
  if (volume < 0) { for (let i = 0; i < N; i++) area[i] = -area[i]; volume = -volume; } // inverted winding
  for (let i = 0; i < N; i++) if (area[i] < 0) area[i] = 0;
  return { axis, lo, hi, dz, n: N, area, volume };
}

const mean = (a, from, to) => { let s = 0, c = 0; for (let i = Math.max(0, from); i < Math.min(a.length, to); i++) { s += a[i]; c++; } return c ? s / c : 0; };

/**
 * Candidate cut planes for one profile.
 * @returns {Array<{axis:number, offset:number, kind:'step'|'neck', score:number, interfaceArea:number, bodyArea:number, ratio:number, volumeLow:number, volumeHigh:number}>}
 */
export function candidatesFromProfile(p, opts = {}) {
  const { stepRatio = 0.5, neckRatio = 0.5, minFrac = 0.015, maxFrac = 0.65 } = opts;
  const { area, n, lo, dz, volume, axis } = p;
  if (!(volume > 0) || n < 20) return [];
  const m = Math.max(3, Math.round(n * 0.04));
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + area[i] * dz;
  const zAt = (i) => lo + i * dz; // lower edge of slice i
  const out = [];

  // prefix / suffix maxima: the "body" size on each side of a slice
  const pre = new Float64Array(n), suf = new Float64Array(n);
  for (let i = 0; i < n; i++) pre[i] = Math.max(i ? pre[i - 1] : 0, area[i]);
  for (let i = n - 1; i >= 0; i--) suf[i] = Math.max(i < n - 1 ? suf[i + 1] : 0, area[i]);

  // --- necks: pronounced local minima ---
  const w = Math.max(2, Math.round(n * 0.02));
  for (let i = m; i < n - m; i++) {
    let isMin = true;
    for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) if (area[k] < area[i]) { isMin = false; break; }
    if (!isMin) continue;
    // plateau of equal minima: only the first one
    if (i > 0 && area[i - 1] === area[i]) continue;
    const body = Math.min(pre[i - 1], suf[i + 1]);
    if (!(body > 0) || area[i] > neckRatio * body) continue;
    const fLow = cum[i] / volume, fHigh = 1 - cum[i + 1] / volume;
    if (Math.min(fLow, fHigh) < minFrac) continue;
    const ratio = area[i] / body;
    out.push({ axis, offset: zAt(i) + dz / 2, kind: 'neck', interfaceArea: area[i], bodyArea: body, ratio,
      volumeLow: fLow, volumeHigh: fHigh, score: (1 - ratio) * Math.min(1, 6 * Math.min(fLow, fHigh)) });
  }

  // --- steps: abrupt area change (appendage on a body), measured over one or several window sizes ---
  for (const wf of (opts.windows || [0.05])) {
  const W = Math.max(3, Math.round(n * wf));
  const ratios = new Float64Array(n).fill(1);
  for (let i = W; i <= n - W; i++) {
    const before = mean(area, i - W, i), after = mean(area, i, i + W);
    if (before > 0 && after > 0) ratios[i] = after / before;
  }
  for (let i = W; i <= n - W; i++) {
    const r = ratios[i];
    const thr = wf > 0.06 ? stepRatio * 0.8 : stepRatio; // wide windows see curved ends (poles of a sphere) as steps: be stricter
    const drop = r < thr, rise = r > 1 / thr;
    if (!drop && !rise) continue;
    // local extremum of the ratio (in log space) so one step yields one candidate
    let best = true;
    for (let k = Math.max(W, i - W); k <= Math.min(n - W, i + W); k++) {
      if (drop ? ratios[k] < r : ratios[k] > r) { best = false; break; }
    }
    if (!best) continue;
    if (i > W && ratios[i - 1] === r) continue;
    // exact location: the slice where the area first falls below / exceeds the midpoint (geometric mean)
    const before = mean(area, i - W, i), after = mean(area, i, i + W);
    const mid = Math.sqrt(before * after);
    let j = i;
    if (drop) { for (j = Math.max(1, i - W); j < Math.min(n, i + W); j++) if (area[j] < mid) break; }
    else { for (j = Math.max(1, i - W); j < Math.min(n, i + W); j++) if (area[j] > mid) break; }
    // put the plane inside the THIN side so the interface is the thin cross-section (not coplanar with the step face)
    const into = Math.max(dz * 0.3, 0.12);
    // the plane goes directly where the thin part starts: walk from inside the thin side towards the body while the area stays at its plateau
    // (the smoothing window above locates the step only roughly, up to a couple of mm too far into the thin side)
    let edge = j, curved = false;
    {
      const t0 = drop ? i : i - W, t1 = drop ? i + W : i;
      const vals = Array.from(area.slice(Math.max(0, t0), Math.min(n, t1))).sort((a, b) => a - b);
      const plateau = vals[Math.floor(vals.length / 2)] || 0;
      // a real appendage is a plateau: its area stays about the same. A curved end (pole of a torus, sphere, dome) shrinks continuously: no step
      {
        const seq = Array.from(area.slice(Math.max(0, t0), Math.min(n, t1))); if (!drop) seq.reverse(); // from the step outwards
        if (seq.length >= 3 && seq[0] > 0) { const rest = seq.slice(1); if (rest.reduce((a, b) => a + b, 0) / rest.length < 0.5 * seq[0]) curved = true; }
        // the whole thin side up to the end of the model: an appendage keeps its size, a dome / pole / tip shrinks
        const full = Array.from(drop ? area.slice(i) : area.slice(0, i)); if (!drop) full.reverse();
        if (full.length >= 3 && full[0] > 0 && full.reduce((a, b) => a + b, 0) / full.length < 0.85 * Math.max(...full)) curved = true;
      }
      const lim = plateau * 1.3 + 1e-9;
      if (drop) { let k = Math.min(n - 1, i + W - 1); while (k > 0 && area[k - 1] <= lim) k--; if (area[k] <= lim) edge = k; }
      else { let k = Math.max(0, i - W); while (k < n - 1 && area[k + 1] <= lim) k++; if (area[k] <= lim) edge = k + 1; }
    }
    if (curved) continue;
    const offset = drop ? zAt(edge) + into : zAt(edge) - into;
    const idxCut = Math.min(n - 1, Math.max(0, Math.floor((offset - lo) / dz)));
    const thinIsHigh = drop;
    const cutCum = cum[idxCut] + (area[idxCut] * ((offset - lo) - idxCut * dz));
    const fLow = cutCum / volume, fHigh = 1 - fLow;
    // both pieces must be worth printing separately; the thin side only decides WHERE the plane goes (small interface)
    if (Math.min(fLow, fHigh) < minFrac) continue;
    const fThin = thinIsHigh ? fHigh : fLow;
    const body = Math.max(before, after);
    const ratio = Math.min(r, 1 / r);
    // size of the appendage: by volume OR by how much of the height it spans (slender chimneys are small but worthwhile)
    const hSmall = (fLow < fHigh) ? (offset - p.lo) : (p.hi - offset);
    const fSmall = Math.min(fLow, fHigh);
    const size = Math.min(1, Math.max(fSmall / 0.03, hSmall / (0.15 * (p.hi - p.lo))));
    out.push({ axis, offset, kind: 'step', interfaceArea: area[idxCut], bodyArea: body, ratio,
      volumeLow: fLow, volumeHigh: fHigh, score: (1 - ratio) * size * 0.95 });
  }
  }

  // one candidate per location: merge near duplicates (keep the better one)
  out.sort((a, b) => b.score - a.score);
  const kept = [];
  const span = p.hi - p.lo;
  for (const c of out) if (!kept.some((k) => Math.abs(k.offset - c.offset) < 0.06 * span)) kept.push(c);
  return kept;
}

/** Profiles for the three axes + the best candidates overall. */
export function analyzeSplit(pos, idx, opts = {}) {
  const { N = 200, maxCandidates = 8, minScore = 0.15 } = opts;
  const profiles = [0, 1, 2].map((a) => sectionProfile(pos, idx, a, N));
  const all = [];
  for (const p of profiles) for (const c of candidatesFromProfile(p, opts)) all.push(c);
  all.sort((a, b) => b.score - a.score);
  const candidates = all.filter((c) => c.score >= minScore).slice(0, maxCandidates).map((c, i) => ({ id: i + 1, ...c }));
  return { profiles, candidates };
}
