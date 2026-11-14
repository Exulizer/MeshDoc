/**
 * splitjobs.js – runs the heavy split work in Web Workers so the page never freezes.
 *   analysis worker : voxel model + suggested cuts (disposable, ends when done)
 *   solid worker    : holds the Manifold solid and cuts it; reused for every cut of the same model
 * If workers are not available (blocked, very old browser) `ok` is false and the caller uses its old in-page path.
 */
const URL_ = new URL('./workers/split.worker.js?v=2.0.0', import.meta.url);

export class SplitJobs {
  constructor() {
    this.ok = typeof Worker !== 'undefined';
    this.workers = { analysis: null, solid: null };
    this.pending = new Map();
    this.seq = 0;
  }

  _worker(kind) {
    let w = this.workers[kind];
    if (w) return w;
    try { w = new Worker(URL_, { type: 'module' }); } catch (e) { this.ok = false; throw e; }
    w.onmessage = (ev) => this._message(kind, ev.data);
    w.onerror = (ev) => {
      // a worker that cannot even start (blocked module / wasm): fall back to the in-page path
      if (kind && this.workers[kind] === w) { this.ok = false; this._failAll(kind, new Error(ev.message || 'worker failed')); }
    };
    this.workers[kind] = w;
    return w;
  }

  _message(kind, m) {
    const job = this.pending.get(m.id); if (!job) return;
    if (m.type === 'error') { this.pending.delete(m.id); job.reject(new Error(m.message)); return; }
    if (m.type === 'quick') { job.onQuick?.(m); return; }
    this.pending.delete(m.id); job.resolve(m);
  }

  _failAll(kind, err) {
    for (const [id, job] of this.pending) if (job.kind === kind) { this.pending.delete(id); job.reject(err); }
  }

  _send(kind, msg, transfer = [], extra = {}) {
    return new Promise((resolve, reject) => {
      let w; try { w = this._worker(kind); } catch (e) { reject(e); return; }
      const id = ++this.seq;
      this.pending.set(id, { kind, resolve, reject, ...extra });
      w.postMessage({ id, ...msg }, transfer);
    });
  }

  /** voxel model first (onQuick), then the suggested cuts; resolves with {candidates, hollow} */
  analyze(pos, idx, N = 100, onQuick = null) {
    const p = new Float32Array(pos), i = idx ? Uint32Array.from(idx) : null;
    return this._send('analysis', { type: 'analyze', pos: p, idx: i, N }, i ? [p.buffer, i.buffer] : [p.buffer], { onQuick });
  }

  /** build the solid inside the solid worker; resolves with {ok, volume} */
  solid(pos, idx) {
    const p = new Float32Array(pos), i = idx ? Uint32Array.from(idx) : null;
    return this._send('solid', { type: 'solid', pos: p, idx: i }, i ? [p.buffer, i.buffer] : [p.buffer]);
  }

  cut(cuts, connector) { return this._send('solid', { type: 'cut', cuts, connector }); }

  /** a new model (or none): stop everything that is running */
  reset() {
    for (const kind of Object.keys(this.workers)) { try { this.workers[kind]?.terminate(); } catch (_) { /* gone */ } this.workers[kind] = null; }
    for (const [id, job] of this.pending) { this.pending.delete(id); job.reject(new Error('cancelled')); }
  }

  /** the analysis worker has done its job */
  endAnalysis() { try { this.workers.analysis?.terminate(); } catch (_) { /* gone */ } this.workers.analysis = null; }
}
