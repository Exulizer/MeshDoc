/**
 * split.worker.js – the heavy parts of the split mode, off the UI thread:
 *   analyze : voxel model first ("quick", ~0.1 s) then the suggested cuts ("analysis", seconds)
 *   solid   : weld + Manifold solid, kept inside the worker
 *   cut     : the whole cut list on that solid; the pieces come back as plain typed arrays
 * One request at a time per worker; answers carry the request id.
 */
import { prepareModel, detectCandidates } from '../splitanalyze.js';
import { buildSolid, cutSolid, toArrays } from '../split.js';

let W = null, solid = null;

async function manifold() {
  if (W) return W;
  const mod = await import('../../vendor/manifold/manifold.js');
  W = await mod.default();
  W.setup();
  return W;
}

const post = (msg, transfer = []) => self.postMessage(msg, transfer);

self.onmessage = async (ev) => {
  const { id, type } = ev.data;
  try {
    if (type === 'analyze') {
      const { pos, idx, N } = ev.data;
      const indices = idx || Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
      const prep = prepareModel(pos, indices, N);
      post({ id, type: 'quick', vox: prep.env, hollow: prep.hollow });
      const res = detectCandidates(prep, pos, indices, { N });
      post({ id, type: 'analysis', candidates: res.candidates, hollow: res.hollow });
    } else if (type === 'solid') {
      const { pos, idx } = ev.data;
      await manifold();
      if (solid) { solid.delete?.(); solid = null; }
      const indices = idx || Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
      const r = buildSolid(W, pos, indices);
      if (!r.solid) { post({ id, type: 'solid', ok: false, status: r.status }); return; }
      solid = r.solid;
      post({ id, type: 'solid', ok: true, volume: solid.volume() });
    } else if (type === 'cut') {
      if (!solid) { post({ id, type: 'error', message: 'no solid' }); return; }
      const res = cutSolid(W, solid, ev.data.cuts, ev.data.connector);
      const transfer = [];
      const parts = res.parts.map((p) => {
        const arrays = toArrays(p.solid); p.solid.delete?.();
        transfer.push(arrays.positions.buffer, arrays.indices.buffer);
        return { arrays, cutFaces: p.cutFaces };
      });
      post({ id, type: 'cut', parts, dowels: res.dowels, warnings: res.warnings, joints: res.joints || [], effects: res.effects }, transfer);
    } else if (type === 'free') {
      if (solid) { solid.delete?.(); solid = null; }
      post({ id, type: 'free' });
    }
  } catch (e) {
    post({ id, type: 'error', message: String(e && e.message || e) });
  }
};
