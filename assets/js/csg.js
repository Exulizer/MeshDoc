import { quantizeIds } from './qweld.js?v=2.0.0';
import * as THREE from 'three';

/**
 * Boolean union of separate parts (shells) using Manifold (WebAssembly, loaded only on demand).
 * Every part must be a closed, manifold solid. Parts that are not are reported and the operation is aborted.
 */
let wasmPromise = null;

export async function loadManifold(url = new URL('../vendor/manifold/manifold.js', import.meta.url).href) {
  if (!wasmPromise) {
    wasmPromise = import(/* @vite-ignore */ url).then(async (mod) => {
      const wasm = await mod.default();
      wasm.setup();
      return wasm;
    }).catch((e) => { wasmPromise = null; throw e; });
  }
  return wasmPromise;
}

/**
 * @param {THREE.BufferGeometry} geometry
 * @param {Int32Array} triangleShell  triangle -> shell index (from MeshAnalyzer.analyze)  — must belong to `geometry`
 * @returns {Promise<{geometry?: THREE.BufferGeometry, notClosed?: number[], shellsAfter?: number}>}
 */
export async function unionShells(geometry, triangleShell, shellCount, { wasm, only = null } = {}) {
  const W = wasm || await loadManifold();
  const { Manifold, Mesh } = W;

  const pos = geometry.getAttribute('position');
  const idx = geometry.index;
  const tris = (idx ? idx.count : pos.count) / 3;
  if (triangleShell.length !== tris) throw new Error('triangleShell does not match geometry');

  // Group triangles by shell. Vertices are merged by POSITION (same 0.1 micron rounding as the analyzer),
  // so indexed meshes with split vertices (uv/normal seams) still form closed solids. Typed arrays only: a huge model must not build millions of strings.
  const q = quantizeIds(pos.array);
  const nU = q.count;
  const triOf = (f, k) => q.ids[idx ? idx.getX(f * 3 + k) : f * 3 + k];
  const cnt = new Int32Array(shellCount);
  for (let f = 0; f < tris; f++) { const sh = triangleShell[f]; if (sh >= 0 && sh < shellCount && (!only || only.has(sh))) cnt[sh]++; }
  const local = new Int32Array(nU).fill(-1);       // a welded vertex belongs to exactly one shell
  const groups = Array.from({ length: shellCount }, (_, i) => ({ nv: 0, v: cnt[i] ? new Float32Array(Math.min(cnt[i] * 3, nU) * 3) : null, t: cnt[i] ? new Uint32Array(cnt[i] * 3) : null, nt: 0 }));
  for (let f = 0; f < tris; f++) {
    const sh = triangleShell[f];
    if (!cnt[sh] || (only && !only.has(sh))) continue;
    const grp = groups[sh];
    const a = triOf(f, 0), b = triOf(f, 1), c = triOf(f, 2);
    if (a === b || b === c || a === c) continue;   // collapsed triangle
    for (let k = 0; k < 3; k++) {
      const u = k === 0 ? a : k === 1 ? b : c;
      let n = local[u];
      if (n < 0) { n = grp.nv++; local[u] = n; const r = q.rep[u] * 3; grp.v[n * 3] = pos.array[r]; grp.v[n * 3 + 1] = pos.array[r + 1]; grp.v[n * 3 + 2] = pos.array[r + 2]; }
      grp.t[grp.nt++] = n;
    }
  }

  // Parts that Manifold does not accept (open, folded, zero volume) are left exactly as they are; they must not block the others.
  const solids = [];
  const notClosed = [];
  groups.forEach((grp, i) => {
    if (!grp.nt) return;
    try {
      const mesh = new Mesh({ numProp: 3, vertProperties: grp.v.slice(0, grp.nv * 3), triVerts: grp.t.slice(0, grp.nt) });
      const m = new Manifold(mesh);
      if (m.status() !== 'NoError' || m.isEmpty()) { notClosed.push(i); m.delete?.(); }
      else solids.push(m);
    } catch (e) { notClosed.push(i); }
    grp.v = null; grp.t = null;   // free the copy right away
  });
  const skip = new Set(notClosed);
  if (solids.length < 2) { solids.forEach((s) => s.delete?.()); return { notClosed, nothing: true }; }

  // Batch union first; if that fails in this browser, fold the parts together one by one
  let united;
  try {
    united = Manifold.union(solids);
  } catch (batchErr) {
    console.warn('Batch union failed, falling back to sequential union', batchErr);
    united = solids[0];
    for (let i = 1; i < solids.length; i++) united = united.add(solids[i]);
  }
  const out = united.getMesh();
  const vp = out.vertProperties, np = out.numProp, tv = out.triVerts;
  const positions = new Float32Array((vp.length / np) * 3);
  for (let i = 0, n = vp.length / np; i < n; i++) {
    positions[i * 3] = vp[i * np]; positions[i * 3 + 1] = vp[i * np + 1]; positions[i * 3 + 2] = vp[i * np + 2];
  }
  let outPos = positions, outIdx = new Uint32Array(tv);
  if (only || skip.size) {
    // Parts that were not selected (or could not be united) stay exactly as they are
    const keepPos = [], keepIdx = [], remap = new Map();
    const base = positions.length / 3;
    for (let f = 0; f < tris; f++) {
      if ((!only || only.has(triangleShell[f])) && !skip.has(triangleShell[f])) continue;
      for (let k = 0; k < 3; k++) {
        const vi = idx ? idx.getX(f * 3 + k) : f * 3 + k;
        let n = remap.get(vi);
        if (n === undefined) { n = base + keepPos.length / 3; remap.set(vi, n); keepPos.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi)); }
        keepIdx.push(n);
      }
    }
    outPos = new Float32Array(positions.length + keepPos.length);
    outPos.set(positions); outPos.set(keepPos, positions.length);
    outIdx = new Uint32Array(tv.length + keepIdx.length);
    outIdx.set(tv); outIdx.set(keepIdx, tv.length);
  }
  const res = new THREE.BufferGeometry();
  res.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  res.setIndex(new THREE.BufferAttribute(outIdx, 1));
  res.computeVertexNormals(); res.computeBoundingBox(); res.computeBoundingSphere();
  const shellsAfter = united.numDecompose ? united.decompose().length : undefined;
  solids.forEach((s) => s.delete?.()); united.delete?.();
  return { geometry: res, shellsAfter, notClosed };
}
