/**
 * selffix.worker.js - resolves self-intersections off the UI thread (100% local, no network).
 * In:  { mode:'repair'|'remesh', positions: Float32Array, indices: Uint32Array|null, voxel? }
 * Out: { type:'progress', percent } ... { type:'result', data } | { type:'error', error }
 *      data = { ok, reason?, positions, indices, ...stats }  (positions/indices only when ok and changed)
 */
import { repairSelfIntersections } from '../selfrepair.js';
import { voxelRemesh } from '../voxelremesh.js';
import { localRemesh } from '../localremesh.js';
import { weldMesh } from '../weld.js';

self.onmessage = (e) => {
  try {
    const t0 = performance.now();
    const { mode, voxel, whole } = e.data;
    const { positions, indices } = weldMesh(e.data.positions, e.data.indices, 1e-4);
    let last = -1;
    // stage names let the UI say what is happening, not just a number
    const stageOf = (f) => (mode === 'remesh' && !whole ? (f < 0.1 ? 'find' : f < 0.7 ? 'build' : f < 0.85 ? 'sew' : 'finish') : mode === 'remesh' ? (f < 0.8 ? 'build' : 'finish') : 'cut');
    const onProgress = (f) => { const p = Math.min(99, Math.round(f * 100)); if (p !== last) { last = p; self.postMessage({ type: 'progress', percent: p, stage: stageOf(f) }); } };
    self.postMessage({ type: 'progress', percent: 0, stage: mode === 'remesh' && !whole ? 'find' : 'cut' });
    const r = mode === 'remesh' ? (whole ? voxelRemesh(positions, indices, { voxel, onProgress }) : localRemesh(positions, indices, { voxel, onProgress })) : repairSelfIntersections(positions, indices);
    const transfer = [];
    if (r.positions) transfer.push(r.positions.buffer);
    if (r.indices) transfer.push(r.indices.buffer);
    self.postMessage({ type: 'result', data: { ...r, durationMs: Math.round(performance.now() - t0) } }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', error: err && err.message ? err.message : String(err) });
  }
};
