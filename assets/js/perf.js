// Sparmodus: erkennt Notebook / schwache Grafik und fährt Viewer-Qualität herunter (weniger CPU, GPU, Lüfter).
// Auto = Heuristik (Touchgerät, integrierte oder Software-Grafik, wenige Kerne, Akkubetrieb); der Nutzer kann Ein / Aus erzwingen.
const KEY = 'meshdoc.eco';
const read = () => { try { const v = localStorage.getItem(KEY); return v === 'on' || v === 'off' ? v : 'auto'; } catch (_) { return 'auto'; } };

const gpuName = () => {
  try {
    const c = document.createElement('canvas'), gl = c.getContext('webgl');
    if (!gl) return '';
    const e = gl.getExtension('WEBGL_debug_renderer_info');
    const s = e ? String(gl.getParameter(e.UNMASKED_RENDERER_WEBGL) || '') : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return s;
  } catch (_) { return ''; }
};

const DISCRETE = /nvidia|geforce|\brtx\b|\bgtx\b|quadro|radeon rx|radeon pro|radeon \d{4}|arc a\d|arc b\d/i;
const WEAK = /intel|uhd|iris|apple|adreno|mali|powervr|swiftshader|llvmpipe|software|radeon graphics|vega \d|microsoft basic/i;

const baseGuess = () => {
  const gpu = gpuName(), cores = navigator.hardwareConcurrency || 4;
  if (matchMedia?.('(pointer: coarse)').matches || navigator.userAgentData?.mobile) return { eco: true, why: 'touch' };
  if (gpu && !DISCRETE.test(gpu) && WEAK.test(gpu)) return { eco: true, why: 'gpu' };
  if (cores <= 4) return { eco: true, why: 'cores' };
  return { eco: false, why: gpu ? 'strong' : 'unknown' };
};

class Perf {
  constructor() {
    this.mode = read(); this._cb = new Set(); this._battery = false;
    const g = baseGuess(); this._base = g;
    this.eco = this._calc();
    try {
      navigator.getBattery?.().then((b) => {
        const upd = () => { this._battery = !b.charging && b.level < 1; this._refresh(); };
        b.addEventListener('chargingchange', upd); b.addEventListener('levelchange', upd); upd();
      }).catch(() => {});
    } catch (_) { /* no battery API */ }
  }
  _calc() { return this.mode === 'on' ? true : this.mode === 'off' ? false : (this._base.eco || this._battery); }
  _refresh() { const e = this._calc(); if (e !== this.eco) { this.eco = e; this._cb.forEach((f) => f(e)); } }
  get reason() { return this.mode !== 'auto' ? 'manual' : this._battery ? 'battery' : this._base.why; }
  setMode(m) { this.mode = m === 'on' || m === 'off' ? m : 'auto'; try { if (this.mode === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, this.mode); } catch (_) { /* ignore */ } this._refresh(); this._cb.forEach((f) => f(this.eco)); }
  cycle() { this.setMode(this.mode === 'auto' ? (this.eco ? 'off' : 'on') : this.mode === 'on' ? 'off' : 'auto'); }
  onChange(f) { this._cb.add(f); return () => this._cb.delete(f); }
}
export const perf = new Perf();
