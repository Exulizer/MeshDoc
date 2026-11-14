/**
 * nonmanifold.js - makes a welded triangle mesh edge-manifold (every edge shared by at most two faces).
 * Pure typed arrays, usable in workers and in Node.
 *
 *  1. Back-to-back twin faces (two bodies that touch with a coincident wall, as CAD exports of several bodies produce) cancel
 *     each other: that wall lies INSIDE the union and must go. Same-direction duplicates are reduced to one.
 *  2. Edges that still carry 3+ faces (two sheets that only touch along an edge or a point) are separated: the faces around the
 *     edge are paired by angle, every pair becomes its own fan and gets its own vertex copy, moved apart by a few microns
 *     so that welding (here, in the slicer, in the CAD program) does not glue the sheets together again.
 *
 * Returns { positions, indices, stats }.
 */

const NM_EPS = 0.004;   // mm: how far touching sheets are moved apart (far above the 1e-4 weld tolerance, far below anything printable)

export function resolveNonManifold(positions, indices, opts = {}) {
  const eps = opts.eps ?? NM_EPS;
  const stats = { twinsRemoved: 0, dupRemoved: 0, edgesSplit: 0, vertsSplit: 0, remaining: 0 };
  let F = indices.length / 3;
  const nV0 = positions.length / 3;

  // ---- 1. twin and duplicate faces ------------------------------------------------------------------------------------
  // numeric key (smallest two vertex ids) plus a short chain for the third id: no string keys, which cost seconds on millions of faces
  const groupAt = new Map();
  const groupList = [];
  for (let f = 0; f < F; f++) {
    let a = indices[3 * f], b = indices[3 * f + 1], c = indices[3 * f + 2], swaps = 0, t;
    if (a > b) { t = a; a = b; b = t; swaps++; }
    if (b > c) { t = b; b = c; c = t; swaps++; }
    if (a > b) { t = a; a = b; b = t; swaps++; }
    const key = a * nV0 + b;
    let g = groupAt.get(key);
    while (g && g.c !== c) g = g.next;
    if (!g) { g = { c, pos: -1, neg: -1, np: 0, nn: 0, next: groupAt.get(key) || null }; groupAt.set(key, g); groupList.push(g); }
    if (swaps % 2 === 0) { g.np++; if (g.pos < 0) g.pos = f; } else { g.nn++; if (g.neg < 0) g.neg = f; }
  }
  const groups = { values: () => groupList };
  const keepFace = new Uint8Array(F);
  let kept = 0;
  for (const g of groups.values()) {
    const net = g.np - g.nn;
    const f = net > 0 ? g.pos : net < 0 ? g.neg : -1;
    if (f >= 0) { keepFace[f] = 1; kept++; }
    stats.twinsRemoved += 2 * Math.min(g.np, g.nn);
    stats.dupRemoved += Math.abs(net) > 0 ? Math.max(0, Math.abs(net) - 1) : 0;
  }
  const idx1 = new Uint32Array(kept * 3);
  { let o = 0; for (let f = 0; f < F; f++) if (keepFace[f]) { idx1[o++] = indices[3 * f]; idx1[o++] = indices[3 * f + 1]; idx1[o++] = indices[3 * f + 2]; } }
  F = kept;

  // ---- 2. edges with 3+ faces ------------------------------------------------------------------------------------------
  const nE = F * 3;
  if (!stats.twinsRemoved && !stats.dupRemoved) {
    // quick test with a native numeric sort: when no edge is shared by 3+ faces there is nothing to resolve
    const keys = new Float64Array(nE);
    for (let f = 0; f < F; f++) for (let j = 0; j < 3; j++) { const a = idx1[3 * f + j], b = idx1[3 * f + (j + 1) % 3]; keys[3 * f + j] = (a < b ? a : b) * nV0 + (a < b ? b : a); }
    keys.sort();
    let multi = false;
    for (let q = 2; q < nE; q++) if (keys[q] === keys[q - 2]) { multi = true; break; }
    if (!multi) return { positions, indices, stats };
  }
  const eKey = new Float64Array(nE), eFace = new Int32Array(nE);
  for (let f = 0; f < F; f++) for (let j = 0; j < 3; j++) {
    const a = idx1[3 * f + j], b = idx1[3 * f + (j + 1) % 3];
    eKey[3 * f + j] = (a < b ? a : b) * nV0 + (a < b ? b : a); eFace[3 * f + j] = f;
  }
  const order = Array.from({ length: nE }, (_, i) => i).sort((x, y) => eKey[x] - eKey[y]);

  const parent = new Int32Array(F * 3); for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (x, y) => { x = find(x); y = find(y); if (x !== y) parent[y] = x; };
  const cornerOf = (f, v) => { const o = 3 * f; return idx1[o] === v ? o : idx1[o + 1] === v ? o + 1 : o + 2; };
  const joinFaces = (f, g, a, b) => { union(cornerOf(f, a), cornerOf(g, a)); union(cornerOf(f, b), cornerOf(g, b)); };

  const P = positions;
  // direction of the face's boundary along the edge a<b: 1 when the face runs a -> b
  const runsUp = (f, a, b) => { const o = 3 * f; for (let j = 0; j < 3; j++) if (idx1[o + j] === a && idx1[o + (j + 1) % 3] === b) return 1; return 0; };

  let i = 0;
  while (i < nE) {
    let j = i; const k0 = eKey[order[i]];
    while (j < nE && eKey[order[j]] === k0) j++;
    const k = j - i;
    if (k === 2) {
      const f = eFace[order[i]], g = eFace[order[i + 1]];
      const a = Math.floor(k0 / nV0), b = k0 - a * nV0;
      joinFaces(f, g, a, b);
    } else if (k >= 3) {
      stats.edgesSplit++; stats.remaining++;
      const a = Math.floor(k0 / nV0), b = k0 - a * nV0;
      const faces = []; for (let q = i; q < j; q++) faces.push(eFace[order[q]]);
      // angle of every face around the edge axis
      const ex = P[3 * b] - P[3 * a], ey = P[3 * b + 1] - P[3 * a + 1], ez = P[3 * b + 2] - P[3 * a + 2];
      const el = Math.hypot(ex, ey, ez) || 1, e = [ex / el, ey / el, ez / el];
      const ref = Math.abs(e[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      let t1 = [ref[1] * e[2] - ref[2] * e[1], ref[2] * e[0] - ref[0] * e[2], ref[0] * e[1] - ref[1] * e[0]];
      const tl = Math.hypot(...t1) || 1; t1 = t1.map((x) => x / tl);
      const t2 = [e[1] * t1[2] - e[2] * t1[1], e[2] * t1[0] - e[0] * t1[2], e[0] * t1[1] - e[1] * t1[0]];
      const ang = faces.map((f) => {
        const o = 3 * f; let c = idx1[o]; if (c === a || c === b) c = idx1[o + 1]; if (c === a || c === b) c = idx1[o + 2];
        const wx = P[3 * c] - P[3 * a], wy = P[3 * c + 1] - P[3 * a + 1], wz = P[3 * c + 2] - P[3 * a + 2];
        const d = wx * e[0] + wy * e[1] + wz * e[2];
        const px = wx - d * e[0], py = wy - d * e[1], pz = wz - d * e[2];
        return Math.atan2(px * t2[0] + py * t2[1] + pz * t2[2], px * t1[0] + py * t1[1] + pz * t1[2]);
      });
      const ord = faces.map((_, q) => q).sort((x, y) => ang[x] - ang[y]).map((q) => faces[q]);
      const up = ord.map((f) => runsUp(f, a, b));
      let best = null, bestScore = -1;
      for (const off of (k % 2 === 0 ? [0, 1] : [0])) {
        const pairs = []; let score = 0;
        const lim = k % 2 === 0 ? k : k - 1;
        for (let q = 0; q < lim; q += 2) { const x = (off + q) % k, y = (off + q + 1) % k; pairs.push([x, y]); if (up[x] !== up[y]) score++; }
        if (score > bestScore) { bestScore = score; best = pairs; }
      }
      for (const [x, y] of best) joinFaces(ord[x], ord[y], a, b);
    }
    i = j;
  }

  // ---- 3. one vertex per fan; the extra copies are moved a few microns apart --------------------------------------------
  const nC = F * 3;
  const fanOf = new Int32Array(nC).fill(-1);   // root corner -> new vertex id
  const perVertex = new Uint32Array(nV0);      // original vertex -> count of fans
  const fanNormal = new Float64Array(nC * 3);  // root corner -> summed face normal
  const newIdx = new Uint32Array(nC);
  const extraPos = [];
  const origOf = [];
  let nV = nV0;
  for (let f = 0; f < F; f++) {
    const o = 3 * f;
    const a = idx1[o], b = idx1[o + 1], c = idx1[o + 2];
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
    const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (let j = 0; j < 3; j++) {
      const r = find(o + j);
      fanNormal[3 * r] += nx; fanNormal[3 * r + 1] += ny; fanNormal[3 * r + 2] += nz;
    }
  }
  for (let c = 0; c < nC; c++) {
    const v = idx1[c], r = find(c);
    let id = fanOf[r];
    if (id < 0) {
      const k = perVertex[v]++;
      if (k === 0) id = v;
      else {
        id = nV++; origOf.push(v);
        const n = [fanNormal[3 * r], fanNormal[3 * r + 1], fanNormal[3 * r + 2]]; const l = Math.hypot(n[0], n[1], n[2]) || 1;
        const s = eps * k / l;
        extraPos.push(P[3 * v] + n[0] * s, P[3 * v + 1] + n[1] * s, P[3 * v + 2] + n[2] * s);
        stats.vertsSplit++;
      }
      fanOf[r] = id;
    }
    newIdx[c] = id;
  }
  const outPos = new Float32Array(nV * 3);
  outPos.set(P.subarray(0, nV0 * 3)); outPos.set(extraPos, nV0 * 3);
  // rare leftovers (odd face counts on an edge): drop the smallest face of such an edge, the hole filler closes the gap
  let idxOut = newIdx;
  for (let round = 0; round < 4; round++) {
    const nF = idxOut.length / 3;
    { // quick native-sort test first: the map below is only needed when some edge still has 3+ faces
      const ks = new Float64Array(nF * 3);
      for (let f = 0; f < nF; f++) for (let j = 0; j < 3; j++) { const a = idxOut[3 * f + j], b = idxOut[3 * f + (j + 1) % 3]; ks[3 * f + j] = (a < b ? a : b) * nV + (a < b ? b : a); }
      ks.sort();
      var bad = new Set(); for (let q = 2; q < ks.length; q++) if (ks[q] === ks[q - 2]) bad.add(ks[q]);
      if (!bad.size) break;
    }
    const m = new Map();
    for (let f = 0; f < nF; f++) for (let j = 0; j < 3; j++) {
      const a = idxOut[3 * f + j], b = idxOut[3 * f + (j + 1) % 3]; const k = (a < b ? a : b) * nV + (a < b ? b : a);
      if (!bad.has(k)) continue;
      let l = m.get(k); if (!l) { l = []; m.set(k, l); } l.push(f);
    }
    const area = (f) => { const a = idxOut[3 * f], b = idxOut[3 * f + 1], c = idxOut[3 * f + 2]; const ux = outPos[3 * b] - outPos[3 * a], uy = outPos[3 * b + 1] - outPos[3 * a + 1], uz = outPos[3 * b + 2] - outPos[3 * a + 2], vx = outPos[3 * c] - outPos[3 * a], vy = outPos[3 * c + 1] - outPos[3 * a + 1], vz = outPos[3 * c + 2] - outPos[3 * a + 2]; return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); };
    const drop = new Set();
    for (const l of m.values()) if (l.length > 2) { let best = l[0], ba = area(l[0]); for (const f of l) { const ar = area(f); if (ar < ba) { ba = ar; best = f; } } drop.add(best); }
    if (!drop.size) break;
    stats.faceDropped = (stats.faceDropped || 0) + drop.size;
    const keep = []; for (let f = 0; f < nF; f++) if (!drop.has(f)) keep.push(idxOut[3 * f], idxOut[3 * f + 1], idxOut[3 * f + 2]);
    idxOut = Uint32Array.from(keep);
  }
  return { positions: outPos, indices: idxOut, stats };
}

/**
 * Makes the winding consistent: faces are flipped so that every edge shared by two faces is run in opposite directions, then every
 * connected piece is turned so that its signed volume is positive (normals outward). Returns the number of flipped faces.
 * Edges with more than two faces are ignored (resolveNonManifold removes them first).
 */
export function orientConsistent(positions, indices) {
  const F = indices.length / 3, nV = positions.length / 3;
  const m = new Map();
  for (let f = 0; f < F; f++) for (let j = 0; j < 3; j++) {
    const a = indices[3 * f + j], b = indices[3 * f + (j + 1) % 3]; const k = (a < b ? a : b) * nV + (a < b ? b : a);
    let l = m.get(k); if (!l) { l = []; m.set(k, l); } l.push(f);
  }
  const nb = Array.from({ length: F }, () => []);
  for (const [k, l] of m) if (l.length === 2) { nb[l[0]].push(l[1]); nb[l[1]].push(l[0]); }
  const dirIn = (f, a, b) => { const o = 3 * f; for (let j = 0; j < 3; j++) if (indices[o + j] === a && indices[o + (j + 1) % 3] === b) return true; return false; };
  const flip = new Uint8Array(F), seen = new Uint8Array(F), comp = new Int32Array(F).fill(-1);
  let nc = 0, flipped = 0;
  const vol = [];
  for (let s = 0; s < F; s++) {
    if (seen[s]) continue;
    const stack = [s]; seen[s] = 1; comp[s] = nc; const members = [s];
    while (stack.length) {
      const f = stack.pop();
      for (const g of nb[f]) {
        if (seen[g]) continue;
        // shared edge: find it
        let a = -1, b = -1;
        for (let j = 0; j < 3 && a < 0; j++) { const x = indices[3 * f + j], y = indices[3 * f + (j + 1) % 3]; if (dirIn(g, x, y) || dirIn(g, y, x)) { a = x; b = y; } }
        // f (after its own flip) runs a->b iff (!flip[f]); g should run b->a
        const fRuns = flip[f] ? dirIn(f, b, a) : dirIn(f, a, b);
        const gRunsAB = dirIn(g, a, b);
        flip[g] = (fRuns === gRunsAB) ? 1 : 0;
        seen[g] = 1; comp[g] = nc; stack.push(g); members.push(g);
      }
    }
    let v = 0;
    for (const f of members) {
      let a = indices[3 * f], b = indices[3 * f + 1], c = indices[3 * f + 2]; if (flip[f]) { const t = b; b = c; c = t; }
      v += positions[3 * a] * (positions[3 * b + 1] * positions[3 * c + 2] - positions[3 * b + 2] * positions[3 * c + 1])
         - positions[3 * a + 1] * (positions[3 * b] * positions[3 * c + 2] - positions[3 * b + 2] * positions[3 * c])
         + positions[3 * a + 2] * (positions[3 * b] * positions[3 * c + 1] - positions[3 * b + 1] * positions[3 * c]);
    }
    if (v < 0) for (const f of members) flip[f] ^= 1;
    nc++;
  }
  const out = new Uint32Array(indices.length);
  for (let f = 0; f < F; f++) {
    out[3 * f] = indices[3 * f]; out[3 * f + 1] = flip[f] ? indices[3 * f + 2] : indices[3 * f + 1]; out[3 * f + 2] = flip[f] ? indices[3 * f + 1] : indices[3 * f + 2];
    if (flip[f]) flipped++;
  }
  return { indices: out, flipped, pieces: nc };
}
