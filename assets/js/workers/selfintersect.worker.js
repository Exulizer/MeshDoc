/**
 * selfintersect.worker.js - runs the self-intersection search off the UI thread (100% local, no network).
 * In:  { positions: Float32Array, indices: Uint32Array|null, maxPairs? }  raw mesh (welded here, off the UI thread)
 * Out: { type:'progress', percent } ... { type:'result', data:{ triangles, positions, indices, pairCount, truncated, durationMs } }
 */
import { findSelfIntersections } from '../selfintersect.js';
import { weldMesh } from '../weld.js';

self.onmessage = (e) => {
  try {
    const t0 = performance.now();
    const { maxPairs } = e.data;
    const { positions, indices } = weldMesh(e.data.positions, e.data.indices, 1e-4);
    let last = -1;
    const r = findSelfIntersections(positions, indices, {
      maxPairs,
      onProgress: (f) => { const p = Math.round(f * 100); if (p !== last) { last = p; self.postMessage({ type: 'progress', percent: p }); } },
    });
    self.postMessage({ type: 'result', data: { triangles: r.triangles, positions, indices, pairCount: r.pairCount, truncated: r.truncated, durationMs: Math.round(performance.now() - t0) } }, [r.triangles.buffer, positions.buffer, indices.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', error: err && err.message ? err.message : String(err) });
  }
};
