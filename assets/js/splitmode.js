import * as THREE from 'three';
import { I18n } from './i18n.js?v=2.0.0';
import { loadJSZip } from './jszip-loader.js?v=2.0.0';
import { buildPlates3MF, buildPlate3MF } from './plates3mf.js?v=2.0.0';
import { MeshExporter } from './exporter.js?v=2.0.0';
import { AXIS_NAMES, sectionProfile } from './splitdetect.js?v=2.0.0';
import { analyzeModel, boundedPart } from './splitanalyze.js?v=2.0.0';
import { SplitJobs } from './splitjobs.js?v=2.0.0';
import { dirProfile } from './splitparts.js?v=2.0.0';
import { perf } from './perf.js?v=2.0.0';
import './finerange.js';
import { sectionOutline, projectedBounds } from './splitsection.js?v=2.0.0';
import { sectionPreview } from './splitjointpv.js?v=2.0.0';
import { buildSolid, cutSolid, toArrays, centroidOfArrays, printRotation, orientForPrint, makeDowel, frameFor, planeOf, rotationBetween, DEFAULT_CONNECTOR, interiorPoint, INSERT_PRESETS, SCREWS, insertPocketDiameter, insertWallFor, insertDepth, screwLength, studLength, headRecess } from './split.js?v=2.0.0';
import { SplitView, SPLIT_COLORS } from './splitview.js?v=2.0.0';

/**
 * splitmode.js – controller of the "Teilen" tab (early alpha).
 * Owns: mode switching without reload (the model stays loaded), the left/right split panels, the cut list,
 * the call into the split engine and the ZIP export. Rendering inside the 3D viewer is done by SplitView.
 */
const MAX_PARTS = 12;
const $ = (id) => document.getElementById(id);
const fmt = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toString();
/** display number: decimal comma in German, point in English (inputs, keys and file names keep fmt) */
const fmtL = (v, d = 1) => { const s = fmt(v, d); return I18n.currentLang === 'en' ? s : s.replace('.', ','); };
const tick = () => new Promise((r) => setTimeout(r, 30));
const RAD = Math.PI / 180;
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const AXIS_E = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** plane normal from a base axis e and two real rotations (degrees, up to 90): towards the frame's u (tu), then up/down towards v (tv) */
function normalFrom(axis, tu, tv) {
  const B = frameFor(AXIS_E[axis]), e = AXIS_E[axis];
  const cu = Math.cos(tu * RAD), su = Math.sin(tu * RAD), cv = Math.cos(tv * RAD), sv = Math.sin(tv * RAD);
  return norm3([0, 1, 2].map((i) => cv * (cu * e[i] + su * B.u[i]) + sv * B.v[i]));
}
/** inverse: dominant axis + angles; the normal may be flipped (n.p = d and -n.p = -d are the same plane) */
function anglesFrom(nIn, d) {
  let n = norm3(nIn), axis = 0;
  for (let k = 1; k < 3; k++) if (Math.abs(n[k]) > Math.abs(n[axis])) axis = k;
  if (n[axis] < 0) { n = n.map((x) => -x); d = -d; }
  const B = frameFor(AXIS_E[axis]);
  return { axis, tu: Math.atan2(dot3(n, B.u), n[axis]) / RAD, tv: Math.asin(Math.max(-1, Math.min(1, dot3(n, B.v)))) / RAD, d };
}
const isAxisAligned = (n) => n.some((v) => Math.abs(v) > 0.9995);

/** the scene is Y-up, the slicer and the exported STL are Z-up: names shown to the user follow the slicer (Z = height) */
const SLICER_AXIS = ['X', 'Z', 'Y'];
const SNAPS = [-90, -60, -45, -30, -15, 0, 15, 30, 45, 60, 90];

export class SplitMode {
  constructor(app) {
    this.app = app;
    this.mode = document.documentElement.dataset.pageMode === 'split' ? 'split' : 'repair';
    this.view = new SplitView(app.viewer);
    this.geom = null;           // geometry the current state belongs to
    this.analysis = null;       // {vox, hollow, candidates}
    this.axis = 1;              // base axis of the plane normal (0 x, 1 y, 2 z) ...
    this.tu = 0; this.tv = 0;   // ... plus tilt (degrees) towards the frame's u / v direction
    this.offset = null; this.pivot = null;
    this.plug = null;           // a chosen part candidate (bounded cut) instead of the manual plane
    this.prof = null;           // area profile along the current normal
    this.cuts = [];             // [{n, d, plug?, meta}]
    this.e1 = null; this._g = null;   // in-plane axis memory of the rings / the ring gesture in progress
    this.editIdx = null;        // index of the applied cut that is loaded into the plane for editing
    this.planeIdle = false;     // right after applying: no pending plane until the user asks for a further cut or edits one
    this.partOrient = {};       // part index -> 'auto' | 'orig' | '+x'|'-x'|'+y'|'-y'|'+z'|'-z' (which side of the part lies on the bed)
    this._orCache = new Map();
    this.result = null;         // {parts:[{arrays, cutFaces, dims}], dowels, warnings}
    this.activeCand = null;
    this.selected = null;
    this.solid = null;          // cached Manifold of the model
    this.adj = { s: 1, du: 0, dv: 0 }; // user adjustment of a bounded cutter: scale and shift of its footprint
    this.baseOverride = null;   // model with shapes added by click (replaces the loaded geometry in this tab)
    this.overrideFrom = null;
    this.addStack = [];         // geometries before each added shape (undo)
    this.conns = [];            // hand-placed connectors [{id, cut, p, type, kind, w, l, rot, h, t, fixed}]
    this.connSeq = 0; this.connSel = null; this.connMode = false; this.connMoving = false; this._seam = new Map();
    this.W = null;
    this.jobs = new SplitJobs();   // heavy work runs in workers; falls back to this thread when workers are unavailable
    this.solidInfo = null; this.solidP = null; this._touched = false;
    this.busy = false;
    this.token = 0;
    this.bind();
    this.view.onPick((i) => this.selectPart(i >= 0 ? i : null));
    this.view.onChip((id) => this.useCandidate(id));
    this.view.onHover((id) => this.hoverCandidate(id));
    this.view.onWarnPick(() => { if ($('splitRight')?.dataset.active !== 'join') return; const t = $('splitConnWarn')?.hidden === false ? $('splitConnWarn') : $('splitSeams'); t?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); });
    this.view.onConnPick((hit) => this.onConnPick(hit));
    this.view.onConnDrag((ev) => this.onConnDrag(ev));
    this.cutSel = null; this.view.cutTitle = I18n.t('splCutDrag'); this.view.cutPrefix = I18n.t('splCutPre');
    this.view.onCutEdit((e) => this.onCutEdit(e));
    this.view.planeChipText = I18n.t('splPlaneChip'); this.view.rotChipText = I18n.t('splRotChip'); this.view.rotTitle = I18n.t('splRotTitle');
    this.view.onPlaneRot((e) => this.onPlaneRot(e));
    this.view.onFootprint((e) => this.onFootprint(e));
    this.reached = 0;
    this.view.onPlaneClick((h) => {
      if (!h.normal) { const n = this.normal(); this.setOffset(h.point[0] * n[0] + h.point[1] * n[1] + h.point[2] * n[2]); return; }
      // click on a face: the cut plane lies flat on exactly that face (a face a few degrees off an axis is made straight first)
      if (this.parked()) { this.setMsg(I18n.t('splParkedHint'), 'warn'); return; }
      let n = h.normal, d = h.d; const k = [0, 1, 2].reduce((a, i) => (Math.abs(n[i]) > Math.abs(n[a]) ? i : a), 0);
      if (Math.abs(n[k]) > 0.9995) { const sg = Math.sign(n[k]); n = [0, 0, 0]; n[k] = sg; d = sg * h.v[k]; }
      this.setNormal(n); this.setOffset(d);
      this.setMsg(I18n.t('splFaceCutOk'), 'ok');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (this.cutSel == null || !this.view.active) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName || '') || e.target?.isContentEditable) return;
      e.preventDefault(); this.removeCut(this.cutSel);
    });
    this.applyMode(this.mode, { push: false });
  }

  // ---------------------------------------------------------------------------------------------- mode switching
  bind() {
    document.querySelectorAll('a[data-mode]').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        this.applyMode(a.dataset.mode, { push: true });
      });
    });
    window.addEventListener('popstate', () => {
      const m = /\/split\/?$/.test(location.pathname) ? 'split' : 'repair';
      if (m !== this.mode) this.applyMode(m, { push: false });
    });

    $('splitAxisSeg')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-axis]');
      if (b) this.setAxis(Number(b.dataset.axis));
    });
    const onTilt = (id, key) => $(id)?.addEventListener('input', (e) => this.setTilt(key, parseFloat(e.target.value)));
    onTilt('splitTiltU', 'tu'); onTilt('splitTiltV', 'tv');
    $('btnSplitTiltReset')?.addEventListener('click', () => this.resetTilt());
    $('btnSplitCorner')?.addEventListener('click', () => this.snapToCorner());
    const onPos = (el) => el.addEventListener('input', () => { const v = parseFloat(el.value); if (Number.isFinite(v)) this.setOffset(v, el); });
    onPos($('splitPos')); onPos($('splitPosRange'));
    { let raf = 0; const again = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; this.placeFab(); }); };
      window.addEventListener('scroll', again, { passive: true }); window.addEventListener('resize', again); new ResizeObserver(again).observe($('viewportWrapper') || document.body); new MutationObserver(again).observe(document.documentElement, { attributes: true, attributeFilter: ['data-page-mode'] }); }
    $('btnSplitPendingBack')?.addEventListener('click', () => { this.setTab('cut'); this.view.pulsePlane?.(); });
    $('splitTabs')?.addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) this.setTab(b.dataset.tab); });
    $('btnSplitApply')?.addEventListener('click', () => this.applyCut());
    $('splitOnlyPart')?.addEventListener('change', (e) => { if (e.target.checked && this.selected == null && this.result?.parts?.length) { let b = 0, bv = -1; this.result.parts.forEach((q, i) => { const v = q.volume ?? q.arrays.positions.length; if (v > bv) { bv = v; b = i; } }); this.selectPart(b); } this.renderOnly(); });
    $('splitSuggestOn')?.addEventListener('change', (e) => {
      if (!this.analysis || this.analysis.detecting) { e.target.checked = !!this.suggestOn; return; }
      this.suggestOn = this._suggestPref = e.target.checked;
      this.analysis.candidates = this.suggestOn ? (this.analysis.all || []) : [];
      this.activeCand = null; this.plug = null; this.resetAdj(); this.renderInfo(); this.render(); this.pushPlane();
    });
    ['splitBound', 'splitBoundSide'].forEach((id) => $(id)?.addEventListener('change', () => { this.plug = null; this.activeCand = null; this.resetAdj(); this.render(); this.pushPlane(); }));
    const onAdj = (id, key, out, fmtv) => $(id)?.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value); if (!Number.isFinite(v)) return;
      this.adj[key] = key === 's' ? v / 100 : v;
      const o = $(out); if (o) o.textContent = fmtv(v);
      this.pushPlane();
    });
    onAdj('splitAdjScale', 's', 'splitAdjScaleV', (v) => `${Math.round(v)} %`);
    onAdj('splitAdjU', 'du', 'splitAdjUV', (v) => `${fmtL(v)} mm`);
    onAdj('splitAdjV', 'dv', 'splitAdjVV', (v) => `${fmtL(v)} mm`);
    $('btnSplitAdjReset')?.addEventListener('click', () => { this.resetAdj(); this.pushPlane(); });
    $('btnSplitAddMode')?.addEventListener('click', () => this.setAddMode(!this.addMode));
    $('btnSplitAddUndo')?.addEventListener('click', () => this.undoShape());
    this.view.onSurfacePick((hit) => this.addShape(hit));
    $('btnSplitReset')?.addEventListener('click', () => this.resetAllArmed());
    $('btnSplitPosReset')?.addEventListener('click', () => this.resetPos());
    // the same two actions sit on top of the viewer so they stay in sight while the side panels scroll
    $('btnTopApply')?.addEventListener('click', () => $('btnSplitApply')?.click());
    window.addEventListener('resize', () => this.fitInsFloat());
    $('splitInsPreviewBox')?.addEventListener('toggle', () => { this.renderInsertInfo(); this.renderJointPreview(); });
    { const f = $('splitInsFloat'), bt = $('splitInsFloatBtn'); let off = false; try { off = localStorage.getItem('meshdoc.insFloatOff') === '1'; } catch (e) { /* storage may be blocked */ }
      const apply = () => { f?.classList.toggle('is-min', off); bt?.setAttribute('aria-expanded', String(!off)); };
      apply(); bt?.addEventListener('click', () => { off = !off; apply(); try { localStorage.setItem('meshdoc.insFloatOff', off ? '1' : '0'); } catch (e) { /* ignore */ } }); }
    $('btnTopReset')?.addEventListener('click', () => $('btnSplitReset')?.click());
    $('splitExplode')?.addEventListener('input', (e) => { let val = Number(e.target.value); if (val <= 3) { val = 0; e.target.value = '0'; } this.view.easeExplode(val / 100); });   // near 0 = exactly 0 (magnet), always eased
    $('splitWall')?.addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (!(v >= 1.2)) e.target.value = '1.2'; });   // safety distance to the outer wall: never below 1.2 mm
    ['splitDowelOn', 'splitJoint', 'splitZinkForm', 'splitZinkAngle', 'splitZinkRelief', 'splitZinkCount', 'splitZinkWidth', 'splitZinkDepth', 'splitZinkDir', 'splitLapDepth', 'splitLapWidth', 'splitTongueDepth', 'splitTongueWidth', 'splitFused', 'splitPegSide', 'splitSeparate', 'splitDia', 'splitLen', 'splitClr', 'splitPegAir', 'splitWall', 'splitMinWall', 'splitCount', ...SplitMode.INSERT_FIELDS].forEach((id) => {
      const el = $(id); if (!el) return;
      // typed values count at once (after a short pause); on leaving the field they are clamped to the allowed range and shown as used
      el.addEventListener('input', () => { if (el.type === 'number' && !(parseFloat(el.value) >= 0)) return; this.syncJointUI(); this.markAutoDirty(); });
      el.addEventListener('change', () => {
        if (el.type === 'number') { const lo = parseFloat(el.min), hi = parseFloat(el.max); let v = parseFloat(el.value); if (!Number.isFinite(v)) v = parseFloat(el.defaultValue); if (Number.isFinite(lo)) v = Math.max(lo, v); if (Number.isFinite(hi)) v = Math.min(hi, v); el.value = String(v); }
        this.syncJointUI(); this.markAutoDirty();
      });
    });
    $('splitInsSize')?.addEventListener('change', () => { this.onInsertPreset(); this.syncJointUI(); });
    ['splitInsOd', 'splitInsUnder', 'splitInsNozzle', 'splitInsMat'].forEach((id) => $(id)?.addEventListener('change', () => { this.clearInsertPick(); this.syncJointUI(); }));
    $('btnSplitInsTest')?.addEventListener('click', () => this.downloadInsertTest());
    $('splitInsChips')?.addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b && !b.disabled) this.pickInsertHole(parseInt(b.dataset.k, 10)); });
    this.syncJointUI();
    // fit feedback: the user reports how the printed test fits, the clearance is nudged and remembered in this browser
    try { const v = parseFloat(localStorage.getItem('meshdoc.split.clr')); if (Number.isFinite(v) && v >= 0 && v <= 0.6 && $('splitClr')) $('splitClr').value = String(v); } catch (_) { /* storage blocked */ }
    $('splitClr')?.addEventListener('change', () => this.saveClr());
    $('splitFitBox')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-fit]'); if (b) { this.fitFeedback(Number(b.dataset.fit)); return; }
      const c = e.target.closest('button[data-clr]'); if (c) this.pickTestHole(Number(c.dataset.clr));
    });
    $('btnSplitFitTest')?.addEventListener('click', () => this.downloadFitTest());
    $('btnSplitJoinApply')?.addEventListener('click', () => { if (this.cuts.length) this.recompute(); });
    ['splitOrient', 'splitBedX', 'splitBedY', 'splitBedZ'].forEach((id) => $(id)?.addEventListener('change', () => { if (id === 'splitOrient') this.partOrient = {}; this.renderParts(); this.updateBed(); }));
    this.initBedPreset();
    this.initEco();
    document.addEventListener('languagechange', () => this.syncBedDims());
    setTimeout(() => this.syncBedDims(), 0);
    $('splitBedView')?.addEventListener('change', () => this.updateBed());
    $('splitPartOrient')?.addEventListener('cs-preview', (e) => this.previewOrient(e.detail.value));
    { const list = $('splitOrientList'), btn = $('splitOrientBtn');
      const open = (on) => { if (!list || !btn) return; list.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (!on) this.view.showGhost(null); };
      btn?.addEventListener('click', () => open(list.hidden));
      document.addEventListener('pointerdown', (e) => { if (list && !list.hidden && !e.target.closest('.orient-dd')) open(false); });
      list?.addEventListener('keydown', (e) => { if (e.key === 'Escape') { open(false); btn?.focus(); } });
      btn?.addEventListener('keydown', (e) => { if (e.key === 'Escape') open(false); });
      list?.addEventListener('click', (e) => {
        const b = e.target.closest('.orient-opt'); if (!b || this.selected == null) return;
        this.partOrient[this.selected] = b.dataset.mode; open(false); this.renderParts(); this.updateBed(); this.syncOrientSelect();
      });
      list?.addEventListener('pointerover', (e) => { const b = e.target.closest('.orient-opt'); if (b) this.previewOrient(b.dataset.mode); });
      list?.addEventListener('pointerleave', () => this.view.showGhost(null));
      list?.addEventListener('focusin', (e) => { const b = e.target.closest('.orient-opt'); if (b) this.previewOrient(b.dataset.mode); });
      list?.addEventListener('focusout', () => this.view.showGhost(null)); }
    $('splitPartOrient')?.addEventListener('change', (e) => {
      if (this.selected == null) return;
      this.view.showGhost(null);
      this.partOrient[this.selected] = e.target.value; this.renderParts(); this.updateBed();
    });
    $('btnSplitExport')?.addEventListener('click', () => this.exportZip());
    $('btnSplitSaveProject')?.addEventListener('click', () => this.saveProject());
    this.bindConns();
    this.bindChart();
  }

  applyMode(mode, { push }) {
    this.mode = mode === 'split' ? 'split' : 'repair'; setTimeout(() => this.syncBedDims(), 0);
    const root = document.documentElement;
    root.dataset.pageMode = this.mode;
    document.querySelectorAll('.mode-tab').forEach((t) => {
      const on = t.dataset.mode === this.mode;
      t.classList.toggle('active', on);
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    if (push) {
      const path = I18n.pagePath(I18n.currentLang, this.mode);
      if (location.pathname !== path) history.pushState({ mode: this.mode }, '', path + location.search);
    }
    I18n.applyLanguage(I18n.currentLang); // title, meta, canonical, hreflang and links of the new mode
    if (this.mode !== 'split') this.setAddMode(false);
    this.view.setActive(this.mode === 'split');
    if (this.mode === 'split') this.refresh(); else { this.view.showPlane(null); this.app.viewer.requestRender?.(); }
    requestAnimationFrame(() => this.app.viewer.onResize?.());
    setTimeout(() => this.app.viewer.onResize?.(), 120);
  }

  // ---------------------------------------------------------------------------------------------- model
  getArrays() {
    const g = this.geom;
    const pos = g.getAttribute('position').array;
    const idx = g.index ? g.index.array : null;
    return { pos, idx };
  }

  /** Called when the mode opens and when the model changed. */
  async refresh() {
    if (this.mode !== 'split') return;
    const appG = this.app.repairedGeometry || this.app.originalGeometry;
    if (this.baseOverride && appG !== this.overrideFrom) { this.baseOverride = null; this.addStack = []; this.setAddMode(false); }
    const g = this.baseOverride || appG;
    this.geom !== g && queueMicrotask(() => this.syncInsertEnabled());
    if (!g) this.syncInsertEnabled();
    // identity + version of the position buffer: also notices in-place edits (moved parts, smoothing)
    const key = g ? `${g.uuid}:${g.getAttribute('position').version}:${g.getAttribute('position').count}` : '';
    if (g === this.geom && key === this.geomKey) { this.render(); return; }
    const token = ++this.token;
    this.geom = g; this.geomKey = key;
    this.reached = 0; this.editIdx = null; this.planeIdle = false; this.cuts = []; this.result = null; this.analysis = null; this.selected = null; this.activeCand = null; this.plug = null; this.prof = null;
    this.conns = []; this.connSel = null; this._seam.clear(); this.setConnMode(false);
    if (this.solid) { this.solid.delete?.(); this.solid = null; }
    this.jobs.reset(); this.solidInfo = null; this.solidP = null; this.notSolid = false;
    this.view.clearAll();
    this.setMsg(null);
    if (!g) { this.view.setBase(null); this.render(); this.setMsg(I18n.t('splNeedModel')); return; }
    this.view.setBase(g);
    this.view.fit();
    this.render(); // clear the lists of the previous model while the analysis runs
    { const si = $('splitInfo'); if (si) si.textContent = I18n.t('splInfoNone'); }
    this.setMsg(I18n.t('splAnalyzing'));
    const nTri = g.index ? g.index.count / 3 : g.getAttribute('position').count / 3;
    this.app.beginLoading({ title: I18n.t('splLoadTitle'), name: `${this.app.currentFileName || ''} \u00b7 ${Math.round(nTri).toLocaleString(I18n.currentLang === 'en' ? 'en-US' : 'de-DE')} \u25b3`, steps: [I18n.t('splLoadS1'), I18n.t('splLoadS2'), I18n.t('splLoadS3')], step: 0, desc: I18n.t('splLoadDesc1'), pct: null });
    await this.app.nextPaint();
    if (token !== this.token) { this.app.endLoading(0); return; }
    this.jobs.reset();
    const { pos, idx } = this.getArrays();
    // the voxel model comes back first (the plane tool works from it); the suggestions follow while the user can already work
    const afterQuick = (vox, hollow) => {
      if (token !== this.token) return;
      this.analysis = { vox, hollow, candidates: [], detecting: true };
      this._touched = false;
      if (this.notSolid) this.setMsg(I18n.t('splNotSolid'), 'err', true); else this.setMsg(hollow ? I18n.t('splHollowNote') : null, hollow ? 'warn' : null);
      this.scrollToWorkArea();
      { const oh = $('splitOrganicHint'); if (oh) oh.hidden = !hollow; }
      this.renderInfo();
      this.axis = 1; this.tu = 0; this.tv = 0; this.e1 = null; this.directionChanged(true);
      this._touched = false;
      this.render(); this.pushPlane();
      this.app.updateLoading({ step: 2, desc: I18n.t('splLoadDesc3') });
      this.app.endLoading(300);
    };
    const afterFull = (candidates) => {
      if (token !== this.token || !this.analysis) return;
      this.analysis.all = candidates; this.analysis.detecting = false;
      // thin-walled / organic shells (hair, figures): the suggestions are mostly noise there, so they start switched off (the user can turn them on)
      this.suggestOn = this._suggestPref === true;   // off by default; a choice the user made stays for the next model
      this.analysis.candidates = this.suggestOn ? candidates : [];
      { const cb = $('splitSuggestOn'); if (cb) cb.checked = this.suggestOn; }
      this.renderInfo();   // the count in the analysis line follows the suggestions
      const best = this.analysis.candidates[0];
      if (best && !this._touched && !this.result) this.pickCandidate(best);   // the user has not started on his own plane: take the best suggestion
      this._touched = false;
      this.render(); this.pushPlane();
    };
    let usedWorker = false;
    if (this.jobs.ok) {
      try {
        // the solid is built in its own worker at the same time (the first cut needs it)
        this.solidP = this.jobs.solid(pos, idx).then((r) => { if (token === this.token) { this.solidInfo = r.ok ? { volume: r.volume } : null; if (r.ok) this.renderInfo(); else { this.notSolid = true; this.setMsg(I18n.t('splNotSolid'), 'err', true); } } return r; }).catch(() => null);
        const done = this.jobs.analyze(pos, idx, 100, (q) => afterQuick(q.vox, q.hollow));
        usedWorker = true;
        done.then((r) => { this.jobs.endAnalysis(); afterFull(r.candidates); }).catch((e) => {
          if (token !== this.token || String(e.message) === 'cancelled') return;
          console.error('analysis failed', e); this.app.endLoading(0);
          if (!this.analysis) { this.setMsg(String(e.message || e), 'err'); this.render(); }
        });
      } catch (e) { usedWorker = false; }
    }
    if (!usedWorker) {   // no workers: the old in-page path (blocks while it runs)
      await tick();
      if (token !== this.token) { this.app.endLoading(0); return; }
      try {
        const a = analyzeModel(pos, idx, { N: 100 });
        afterQuick(a.vox, a.hollow); afterFull(a.candidates);
      } catch (e) {
        console.error('analysis failed', e);
        this.analysis = null;
        await this.app.endLoading(0);
        this.setMsg(String(e.message || e), 'err');
        this.render();
        return;
      }
      this.ensureSolid().then((ok) => { if (ok && token === this.token) this.renderInfo(); }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------------------------- plane state
  profile() { return this.prof; }
  normal() { return normalFrom(this.axis, this.tu, this.tv); }

  // ---------------------------------------------------------------------------------------------- analysis line / added shapes
  /** "Eco" button in the viewer toolbar: Auto -> On -> Off; the viewer follows (resolution, frame rate, GPU choice at load) */
  initEco() {
    const btn = $('toggleEco'); if (!btn || btn.dataset.ecoBound) return; btn.dataset.ecoBound = '1';
    const paint = () => {
      btn.classList.toggle('active', perf.eco); btn.setAttribute('aria-pressed', String(perf.eco));
      const st = I18n.t(perf.mode === 'auto' ? 'ecoAuto' : perf.mode === 'on' ? 'ecoOn' : 'ecoOff', { r: I18n.t('ecoWhy_' + perf.reason) });
      btn.title = st; btn.setAttribute('aria-label', st);
    };
    btn.addEventListener('click', () => { perf.cycle(); paint(); this.app.showToast?.(btn.title, 'info'); this.app.viewer?.requestRender(); });
    perf.onChange(paint); document.addEventListener('languagechange', paint); paint();
    // no toast on load: the mode shows in the button and its tooltip, and a click explains it
  }

  /** print bed: a list of common sizes plus "custom" (three number fields); the choice is remembered */
  initBedPreset() {
    const sel = $('splitBedPreset'), box = $('splitBedCustom'); if (!sel || !box) return;
    const ids = ['splitBedX', 'splitBedZ', 'splitBedY'];
    const apply = (fire) => {
      const custom = sel.value === 'custom';
      box.hidden = !custom;
      if (!custom) { const v = sel.value.split(',').map(Number); ids.forEach((id, k) => { const e = $(id); if (e) e.value = String(v[k]); }); }
      try { localStorage.setItem('meshdoc.split.bed', custom ? 'custom:' + ids.map((id) => $(id)?.value).join(',') : sel.value); } catch (_) { /* ignore */ }
      if (fire) $('splitBedX')?.dispatchEvent(new Event('change', { bubbles: true }));
    };
    try {
      const saved = localStorage.getItem('meshdoc.split.bed');
      if (saved && saved.startsWith('custom:')) { const v = saved.slice(7).split(',').map(Number); if (v.length === 3 && v.every((x) => x >= 20)) { ids.forEach((id, k) => { const e = $(id); if (e) e.value = String(v[k]); }); sel.value = 'custom'; } }
      else if (saved && [...sel.options].some((o) => o.value === saved)) sel.value = saved;
    } catch (_) { /* ignore */ }
    apply(false);
    sel.addEventListener('change', () => { apply(true); this.frameBed(); });
    ids.forEach((id) => $(id)?.addEventListener('change', () => { if (sel.value === 'custom') { apply(false); this.frameBed(); } }));
  }

  /** result line under each step in the left rail: what this step produced so far */
  renderRail() {
    const set = (k, txt) => { const e = $('splRail_' + k); if (e) e.textContent = txt; };
    const r = this.result, c = this.cuts.length;
    set('cut', r && c ? I18n.t(c === 1 ? 'splRailCuts' : 'splRailCutsN', { c, p: r.parts.length }) : I18n.t('splRailNoCut'));
    const jn = r ? this.joinCount() : 0;
    set('join', !r ? I18n.t('splRailLock') : jn > 0 ? I18n.t('splRailJoinN', { n: jn }) : I18n.t('splRailGlue'));
    set('export', !r ? I18n.t('splRailLock') : I18n.t('splRailFit', { c: String($('splitClr')?.value || '0.2').replace('.', I18n.currentLang === 'en' ? '.' : ',') }));
  }

  /** a loaded model should show the whole work area (3D view with its buttons): on desktop the page scrolls up to it once per model */
  scrollToWorkArea() {
    try {
      if (window.innerWidth < 861 || this._scrolledFor === this.token) return;
      if (document.getElementById('navSticky')) return;   // die Werkzeug-Leiste (toolbar.js) bringt die Seite nach dem Laden selbst in die Ruhelage; ein zweiter Sprung käme später und schöbe die Seitenleisten unter die Leiste
      this._scrolledFor = this.token;
      const grid = document.querySelector('.dashboard-grid'); if (!grid) return;
      const top = grid.getBoundingClientRect().top;
      if (top > 24) window.scrollBy({ top: top - 12, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    } catch { /* scrolling is a convenience only */ }
  }

  renderInfo() {
    const el = $('splitInfo'); if (!el) return;
    if (!this.analysis || !this.geom) { el.textContent = I18n.t('splInfoNone'); return; }
    this.geom.computeBoundingBox();
    const sz = this.geom.boundingBox.getSize(new THREE.Vector3());
    const vox = this.analysis.vox;
    const vol = (this.solidInfo ? this.solidInfo.volume : this.solid ? this.solid.volume() : vox.count * vox.vs ** 3) / 1000; // exact once the solid is built
    el.textContent = I18n.t('splInfoLine', {
      x: fmtL(sz.x), y: fmtL(sz.y), z: fmtL(sz.z), vol: fmtL(vol),
      kind: I18n.t(this.analysis.hollow ? 'splInfoHollow' : 'splInfoSolid'),
    });
    const nf = this.analysis.candidates.length;   // "0 suggestions" says nothing: only a real number is shown
    if (nf > 0) el.textContent += ' · ' + I18n.t('splInfoFound', { n: nf });
  }

  setAddMode(on) {
    this.addMode = !!on && this.mode === 'split' && !!this.geom;
    this.view.setSurfacePick(this.addMode);
    const b = $('btnSplitAddMode');
    if (b) { b.setAttribute('aria-pressed', String(this.addMode)); b.textContent = I18n.t(this.addMode ? 'splShapeStop' : 'splShapeStart'); }
    const u = $('btnSplitAddUndo'); if (u) u.disabled = !this.addStack.length;
  }

  async addShape(hit) {
    if (!this.addMode || this.busy || !this.geom) return;
    this.busy = true; this._fab && this.renderFab(this._fab); this.setMsg(I18n.t('splBusy')); await tick();
    try {
      if (!this.W) { const { loadManifold } = await import('./csg.js?v=2.0.0'); this.W = await loadManifold(); }
      const { pos, idx } = this.getArrays();
      const indices = idx ? Uint32Array.from(idx) : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
      const base = buildSolid(this.W, new Float32Array(pos), indices);
      if (!base.solid) throw new Error(I18n.t('splShapeFail'));
      const type = $('splitShapeType')?.value || 'cyl';
      const w = Math.max(0.5, parseFloat($('splitShapeW')?.value) || 6), h = Math.max(0.5, parseFloat($('splitShapeH')?.value) || 6);
      const sink = Math.min(1, h * 0.4); // the shape starts a little inside the model so it really fuses
      const { Manifold } = this.W;
      let shape;
      if (type === 'box') shape = Manifold.cube([w, w, h + sink], false).translate([-w / 2, -w / 2, -sink]);
      else if (type === 'sph') shape = Manifold.sphere(w / 2, 32).translate([0, 0, w / 2 - sink]);
      else shape = Manifold.cylinder(h + sink, w / 2, w / 2, 48, false).translate([0, 0, -sink]);
      const R = rotationBetween([0, 0, 1], hit.normal);   // row-major 3x3
      const m = [R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0, hit.point[0], hit.point[1], hit.point[2], 1];
      const placed = shape.transform(m); shape.delete?.();
      const merged = base.solid.add(placed); base.solid.delete?.(); placed.delete?.();
      if (merged.isEmpty()) { merged.delete?.(); throw new Error(I18n.t('splShapeFail')); }
      const a = toArrays(merged); merged.delete?.();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(a.positions, 3));
      g.setIndex(new THREE.BufferAttribute(a.indices, 1));
      g.computeVertexNormals();
      this.addStack.push(this.geom);
      this.overrideFrom = this.overrideFrom || this.app.repairedGeometry || this.app.originalGeometry;
      this.baseOverride = g;
    } catch (e) {
      console.error('add shape failed', e);
      this.busy = false; this.setMsg(String(e.message || e), 'err'); return;
    }
    this.busy = false;
    const u = $('btnSplitAddUndo'); if (u) u.disabled = false;
    await this.refresh();
  }

  async undoShape() {
    if (!this.addStack.length || this.busy) return;
    const prev = this.addStack.pop();
    const appG = this.app.repairedGeometry || this.app.originalGeometry;
    this.baseOverride = prev === appG ? null : prev;
    const u = $('btnSplitAddUndo'); if (u) u.disabled = !this.addStack.length;
    await this.refresh();
  }

  /** the cut that "apply" would make right now */
  pendingCut() {
    const c = this._pendingCut0();
    const adj = $('splitCutAdjust'); if (adj) adj.hidden = !c.plug;
    return c.plug ? this.adjusted(c) : c;
  }

  /** the bounded cutter after the user's scale / shift of its footprint */
  adjusted(c) {
    const { s, du, dv } = this.adj;
    if (s === 1 && !du && !dv) return c;
    const h = c.plug.hull; let cu = 0, cv = 0; for (const q of h) { cu += q[0]; cv += q[1]; } cu /= h.length; cv /= h.length;
    return { n: c.n, d: c.d, plug: { ...c.plug, hull: h.map(([u, v]) => [cu + (u - cu) * s + du, cv + (v - cv) * s + dv]) } };
  }

  /** drag / wheel on the footprint in the 3D view */
  onFootprint(e) {
    if (e.phase === 'start') { this._adjStart = { du: this.adj.du, dv: this.adj.dv }; return; }
    if (e.phase === 'end') return;
    const lim = 150;
    if (e.phase === 'move' && this._adjStart) { this.adj.du = Math.max(-lim, Math.min(lim, this._adjStart.du + e.du)); this.adj.dv = Math.max(-lim, Math.min(lim, this._adjStart.dv + e.dv)); }
    if (e.phase === 'scale') this.adj.s = Math.max(0.2, Math.min(4, this.adj.s * e.f));
    const set = (id, v, out, txt) => { const el = $(id); if (el) el.value = v; const o = $(out); if (o) o.textContent = txt; };
    set('splitAdjScale', Math.round(this.adj.s * 100), 'splitAdjScaleV', `${Math.round(this.adj.s * 100)} %`);
    set('splitAdjU', this.adj.du, 'splitAdjUV', `${fmtL(this.adj.du)} mm`);
    set('splitAdjV', this.adj.dv, 'splitAdjVV', `${fmtL(this.adj.dv)} mm`);
    this.pushPlane();
  }

  resetAdj() {
    this.adj = { s: 1, du: 0, dv: 0 };
    const set = (id, v, out, txt) => { const e = $(id); if (e) e.value = v; const o = $(out); if (o) o.textContent = txt; };
    set('splitAdjScale', 100, 'splitAdjScaleV', '100 %'); set('splitAdjU', 0, 'splitAdjUV', '0 mm'); set('splitAdjV', 0, 'splitAdjVV', '0 mm');
  }

  _pendingCut0() {
    this._pb = null;
    if (this.plug) return { n: this.plug.cut.n, d: this.plug.cut.d, plug: this.plug.cut.plug };
    const n = this.normal();
    // "only the part standing on the plane": the rest of that side (e.g. the bow rim next to a cabin) stays with the body
    if ($('splitBound')?.checked && this.analysis) {
      const bp = boundedPart(this.analysis.vox, n, this.offset, { side: Number($('splitBoundSide')?.value || 0), force: true });
      if (bp) { this._pb = bp; return { n: bp.n, d: bp.d, plug: bp.plug }; }
    }
    return { n, d: this.offset };
  }

  /** the real outline of the model on the pending plane (any orientation) + the footprint of a bounded cutter */
  renderSection() {
    const svg = $('splitSection'); if (!svg) return;
    svg.textContent = '';
    const info = $('splitSectionInfo');
    if (!this.analysis || this.offset == null || !this.geom) { if (info) info.textContent = ''; return; }
    const cut = this.pendingCut();
    const B = cut.plug ? { u: cut.plug.u, v: cut.plug.v } : frameFor(cut.n);
    const { pos, idx } = this.getArrays();
    const key = `${this.geom.uuid}|${B.u.map((x) => x.toFixed(3))}|${B.v.map((x) => x.toFixed(3))}`;
    if (this._secKey !== key) { this._secKey = key; this._secBounds = projectedBounds(pos, B); }
    const bd = this._secBounds;
    const NS = 'http://www.w3.org/2000/svg', W = 300, H = 190, M = 10;
    const sc = Math.min((W - 2 * M) / Math.max(1e-6, bd.u1 - bd.u0), (H - 2 * M) / Math.max(1e-6, bd.v1 - bd.v0));
    const ox = (W - (bd.u1 - bd.u0) * sc) / 2, oy = (H - (bd.v1 - bd.v0) * sc) / 2;
    const X = (u) => (ox + (u - bd.u0) * sc).toFixed(1), Y = (v) => (H - oy - (v - bd.v0) * sc).toFixed(1);
    const sec = sectionOutline(pos, idx, cut.n, cut.d, B);
    const el = (name, attrs) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
    // the fixed frame of the whole model (so the picture does not jump) + the section outline
    el('rect', { x: X(bd.u0), y: Y(bd.v1), width: ((bd.u1 - bd.u0) * sc).toFixed(1), height: ((bd.v1 - bd.v0) * sc).toFixed(1), class: 'sec-frame' });
    if (cut.plug) el('polygon', { points: cut.plug.hull.map(([u, v]) => `${X(u)},${Y(v)}`).join(' '), class: 'sec-cutter' });
    if (sec.count) {
      let dstr = '';
      for (let i = 0; i < sec.segs.length; i += 4) dstr += `M${X(sec.segs[i])} ${Y(sec.segs[i + 1])}L${X(sec.segs[i + 2])} ${Y(sec.segs[i + 3])}`;
      el('path', { d: dstr, class: 'sec-line' });
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let i = 0; i < sec.segs.length; i += 2) { const u = sec.segs[i], v = sec.segs[i + 1]; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
      if (info) info.textContent = I18n.t('splSectionInfo', { a: Math.round(sec.area), w: fmtL(u1 - u0), h: fmtL(v1 - v0) }) + ' · ' + I18n.t('splSectionLegend');
    } else if (info) info.textContent = I18n.t('splSectionNone');
    // 10 mm scale bar
    const bx = M, by = H - 4; el('line', { x1: bx, x2: (bx + 10 * sc).toFixed(1), y1: by, y2: by, class: 'sec-scale' });
    const t = el('text', { x: (bx + 10 * sc + 4).toFixed(1), y: by + 3, class: 'sec-text' }); t.textContent = '10 mm';
  }

  /** right column: one step at a time (Schnitt / Verbinden / Export) instead of one very long panel */
  setTab(t) {
    const root = $('splitRight'); if (!root) return;
    if ((t === 'join' || t === 'export') && !this.result) return;   // the steps follow each other: connect and export need a cut first
    const changed = root.dataset.active !== t;
    root.dataset.active = t; this.syncInsFloat(); this.reached = Math.max(this.reached || 0, t === 'join' ? 1 : t === 'export' ? 2 : 0);
    document.querySelectorAll('#splitTabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    // placing connectors by click belongs to the Join tab only: on Cut / Export a click selects a part and must never add a connector
    if (t !== 'join') { if (this.connMode) this.setConnMode(false); }
    else if (this.joinMode === 'manual' && this.result && !this.connMode) this.setConnMode(true);
    // every step change: the parts slide together once, so the new step starts from the assembled object (Export keeps the slider value)
    const sliderVal = t === 'export' ? Number($('splitExplode')?.value || 0) / 100 : 0;
    if (t !== 'export') { const sl = $('splitExplode'); if (sl) sl.value = 0; }
    if (changed && this.result?.parts?.length > 1) { cancelAnimationFrame(this._exp); this.view.assemble(Math.max(0.5, this.view.explode || 0), sliderVal); }
    else if (t !== 'export') this.collapseExplode();   // the exploded view belongs to the Export tab: leaving it brings the parts back together
    this.updateBed(); this.renderGuide(); this.syncCutHandles();
  }

  /** a cut plane that was set but not applied yet is not part of the result: say so on the other tabs, with a way back */
  renderPending() {
    const box = $('splitPending'); if (!box) return;
    const tab = $('splitRight')?.dataset.active || 'cut';
    const pending = !!this.result && tab !== 'cut' && (this.editIdx != null || !this.planeIdle);
    box.hidden = !pending;
    if (!pending) return;
    $('splitPendingT').textContent = I18n.t(this.editIdx != null ? 'splPendEditT' : 'splPendT');
    $('splitPendingX').textContent = I18n.t(this.editIdx != null ? 'splPendEditX' : 'splPendX');
    $('btnSplitPendingBack').textContent = I18n.t('splPendBack');
  }

  collapseExplode() {
    const sl = $('splitExplode'); const from = this.view.explode || 0;
    cancelAnimationFrame(this.view._ease); this.view._easing = false;
    if (sl) sl.value = 0;
    if (from <= 0) return;
    cancelAnimationFrame(this._exp); const t0 = performance.now();
    const step = (now) => { const k = Math.min(1, (now - t0) / 280); this.view.setExplode(from * (1 - k * k * (3 - 2 * k))); if (k < 1) this._exp = requestAnimationFrame(step); };
    this._exp = requestAnimationFrame(step);
  }

  /** bottom bar of the guided flow: one primary action per step, always at the same place, a way back, and the reason when it is not possible yet */
  renderNav(tab, guideBlocked) {
    const nx = $('btnSplitNavNext'), bk = $('btnSplitNavBack'), why = $('splitNavWhy'); if (!nx || !bk || !why) return;
    const pendingPlane = !!this.analysis && (!this.result || !this.planeIdle || this.editIdx != null);
    let label = '', act = null, off = false, note = '', back = null, soft = false;
    if (tab === 'cut') {
      if (pendingPlane) {
        const ap = $('btnSplitApply'); label = ap?.textContent || I18n.t('splApplyCut'); act = () => ap?.click(); off = !!ap?.disabled;
        if (this.editIdx != null) back = ['splEditCancelShort', () => this.cancelEdit()];   // confirm or drop: both always in reach at the bottom of the 3D view
        else if (this.result) back = ['splDiscardPlane', () => $('btnSplitDiscardPlane')?.click()];
      }
      else if (this.result) { label = I18n.t('splNavToJoin'); act = () => this.setTab('join'); }
      else { label = I18n.t('splNavToJoin'); off = true; note = I18n.t('splNavNeedModel'); }
    } else if (tab === 'join') {
      back = ['splNavBackCut', () => this.setTab('cut')];
      label = I18n.t('splNavToExport'); act = () => this.setTab('export');
      const none = this.result && !this.joinCount();
      if (none) note = I18n.t('splNavNoConn');
    } else {
      back = ['splNavBackJoin', () => this.setTab('join')];
      const ex = $('btnSplitExport'); label = I18n.t('splG_export_b'); act = () => ex?.click(); off = !!ex?.disabled;
      if (guideBlocked) {   // not a dead button: it takes the user to the open question in the guide card and lights it up
        note = I18n.t('splNavNeedFit'); soft = true;
        act = () => { const g = $('splitGuide'); if (!g) return; g.scrollIntoView({ block: 'center', behavior: 'smooth' }); g.classList.add('is-attn'); clearTimeout(this._attnT); this._attnT = setTimeout(() => g.classList.remove('is-attn'), 3200); };
      }
    }
    nx.textContent = label; nx.disabled = off; nx.onclick = act;
    bk.hidden = !back; if (back) { bk.textContent = I18n.t(back[0]); bk.onclick = back[1]; }
    why.hidden = !note; why.textContent = note;
    this.renderFab({ tab, label, act, off, note, back, soft });
  }

  /** the floating copy of the bottom bar: one pill at the bottom centre of the viewer, step number inside, a small way back beside it */
  renderFab({ tab, label, act, off, note, back, soft }) {
    const fab = $('splitFab'); if (!fab) return;
    this._fab = { tab, label, act, off, note, back, soft };
    const nx = $('btnSplitFabNext'), bk = $('btnSplitFabBack'), why = $('splitFabWhy');
    const step = tab === 'cut' ? 1 : tab === 'join' ? 2 : 3;
    $('splitFabStep').textContent = String(step);
    $('splitFabLabel').textContent = label;
    nx.disabled = off || !!this.busy; nx.onclick = act; nx.classList.toggle('running', !!this.busy); nx.classList.toggle('is-soft', !!soft);
    nx.setAttribute('aria-label', label);
    bk.hidden = !back; if (back) { bk.textContent = I18n.t(back[0]); bk.onclick = back[1]; }
    why.hidden = !note || !!this.busy; why.textContent = note || '';
    fab.hidden = !(this.analysis || this.geom);
    this.placeFab();
  }

  /** anchored to the viewer: centred under its middle, at its bottom edge, inside the window; hidden while the viewer is out of sight */
  placeFab() {
    const fab = $('splitFab'), vw = $('viewportWrapper'); if (!fab || !vw || fab.hidden) return;
    const r = vw.getBoundingClientRect(), H = window.innerHeight;
    const show = r.height > 160 && r.top < H - 90 && r.bottom > 140 && document.documentElement.dataset.pageMode === 'split';
    fab.classList.toggle('is-in', show);
    if (!show) return;
    fab.style.left = Math.round(r.left + r.width / 2) + 'px';
    fab.style.bottom = Math.max(18, Math.round(H - r.bottom + 54)) + 'px';
    fab.style.maxWidth = Math.max(220, Math.round(r.width - 24)) + 'px';
  }

  /** the card on top of the right column: what to do now, and one button that does it */
  renderGuide() {
    this.renderPending();
    const t = $('splitGuideTitle'), x = $('splitGuideText'), b = $('btnSplitGuide'); if (!t || !x || !b) return;
    const tab = $('splitRight')?.dataset.active || 'cut';
    let st = 'load';
    if (this.analysis || this.geom) st = 'cut';
    if (this.result) st = tab === 'export' ? 'export' : (tab === 'join' ? 'join' : 'cuts');
    let gk = st;
    if (st === 'cut' && this.analysis) { const nc = (this.analysis.candidates || []).length; gk = this.analysis.detecting ? 'cutBusy' : nc ? 'cutSome' : (this.suggestOn === false && this.analysis.all?.length) ? 'cutOff' : 'cutNone'; }   // the first step says what the analysis found
    t.textContent = I18n.t('splG_' + gk + '_t', { n: this.result ? this.result.parts.length : (this.analysis?.candidates || []).length }); x.textContent = I18n.t('splG_' + gk + '_x', { n: gk === 'cutOff' ? this.analysis.all.length : (this.analysis?.candidates || []).length });
    $('splitGuide')?.classList.toggle('is-attn', gk === 'cutNone');
    const act = { cut: ['splG_cut_b', () => $('btnTopApply')?.click()], cuts: ['splG_cuts_b', () => this.setTab('join')], join: ['splG_join_b', () => this.setTab('export')], export: ['splG_export_b', () => $('btnSplitExport')?.click()] }[st];
    b.hidden = !act || (st === 'cut' && !this.analysis);
    if (act) { b.textContent = I18n.t(act[0]); b.onclick = act[1]; }
    // fit test: part of the flow. Order: download + print the test -> pick the number that fits -> export.
    const fn = $('splitGuideNote'), fb = $('btnSplitGuideFit'), chips = $('splitGuideChips'), sk = $('btnSplitGuideSkip'), hv = $('btnSplitGuideHave');
    if (fn && fb && chips && sk && hv) {
      let known = false, dl = false;
      try { known = localStorage.getItem('meshdoc.split.clr') != null; dl = localStorage.getItem('meshdoc.split.fitDl') != null; } catch (_) { /* storage blocked */ }
      const needs = !!this.result && this.joinCount() > 0 && !known && $('splitJoint')?.value !== 'insert' && (st === 'export' || st === 'join');   // the test takes long to print and does not depend on the model: offered as soon as connectors exist (join), gates the export
      fn.hidden = fb.hidden = sk.hidden = chips.hidden = hv.hidden = !needs;
      { const how = $('splitFitHow'); if (how) { if (needs && how.hidden) how.open = true; how.hidden = !needs; } }
      const det = $('splitFitDet');
      if (det) {   // after the fit is set: small, folded "adjust" box in the same card
        const show = !!this.result && this.joinCount() > 0 && known && st === 'export';
        det.hidden = !show;
        const sm = $('splitFitSum'); if (sm) sm.textContent = I18n.t('splG_adj_s', { c: String($('splitClr')?.value || '0.2').replace('.', I18n.currentLang === 'en' ? '.' : ',') });
      }
      this.syncFitChips();
      { const hp = document.querySelector('#splitFitHow p'); if (hp) { const z = this.zinkTestOn(); hp.dataset.i18n = z ? 'splG_fitHow_xz' : 'splG_fitHow_x'; hp.textContent = I18n.t(hp.dataset.i18n); } }
      if (needs) {
        const zk = this.zinkTestOn() ? 'z' : '';
        fn.textContent = I18n.t((dl ? 'splG_fitB_x' : 'splG_fitA_x') + zk);
        fb.textContent = I18n.t(dl ? 'splG_fitB_b' : 'splG_fitA_b');
        fb.classList.toggle('btn-primary', !dl); fb.classList.toggle('btn-secondary', dl);   // the recommended first step is the clear one
        fb.onclick = async () => { await this.downloadFitTest(); try { localStorage.setItem('meshdoc.split.fitDl', '1'); } catch (_) { /* ignore */ } this.renderGuide(); };
        chips.hidden = !dl;
        hv.hidden = dl; hv.textContent = I18n.t('splG_have_b');
        hv.onclick = () => { try { localStorage.setItem('meshdoc.split.fitDl', '1'); } catch (_) { /* ignore */ } this.renderGuide(); };
        chips.onclick = (e) => { const c = e.target.closest('button[data-clr]'); if (c) this.pickTestHole(Number(c.dataset.clr)); };
        sk.textContent = I18n.t('splG_skip_b', { c: String($('splitClr')?.value || '0.2').replace('.', I18n.currentLang === 'en' ? '.' : ',') });
        sk.onclick = () => this.saveClr();
        if (st === 'export') b.hidden = true; // export only after the fit is set (or skipped on purpose)
      }
    }
    const dp = $('btnSplitDiscardPlane');   // a new, not yet applied plane is visible next to the existing cut: offer to drop it
    if (dp) { dp.hidden = !(this.result && this.analysis && !this.planeIdle && this.editIdx == null); dp.onclick = () => { this.planeIdle = true; this.setMsg(null); this.render(); this.pushPlane(); this.syncCutHandles(true); }; }
    const mb = $('btnSplitGuideMore');
    if (mb) { mb.hidden = !((st === 'join' || st === 'cuts') && this.result); mb.textContent = I18n.t('splG_more_b'); mb.onclick = () => this.startNextCut(); }
    const blocked = b.hidden;   // the guide's own button: kept for the fit-test gating, but the single action now lives in the bottom bar
    b.hidden = true;
    this.renderNav(tab, blocked);
    const tabs = $('splitTabs');
    if (tabs) {
      tabs.querySelector('[data-tab=cut]')?.toggleAttribute('data-done', !!this.result);
      for (const k of ['join', 'export']) { const bt = tabs.querySelector(`[data-tab=${k}]`); if (bt) { const lock = !this.result; bt.setAttribute('aria-disabled', String(lock)); bt.title = lock ? I18n.t('splStepLocked') : ''; } }
      tabs.querySelector('[data-tab=join]')?.toggleAttribute('data-done', !!this.result && this.reached >= 2 && this.joinCount() > 0);
    }
    this.renderRail();
  }

  /** The voxel profile is binned on the grid (up to one voxel off). The slider / clamp range must be the real extent of the model along the normal: bottom = 0 mm, top = model height. */
  fitProfile(p) {
    const arr = this.geom?.getAttribute('position')?.array;
    if (!arr || !p) return p;
    const [nx, ny, nz] = p.dir; let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < arr.length; i += 3) { const h = arr[i] * nx + arr[i + 1] * ny + arr[i + 2] * nz; if (h < lo) lo = h; if (h > hi) hi = h; }
    if (!(hi > lo)) return p;
    p.binLo = p.lo; p.lo = lo; p.hi = hi;
    return p;
  }

  /** recompute the area profile for the current normal; keeps the offset inside the model */
  directionChanged(centre = false) {
    if (!this.analysis) return;
    this.planeIdle = false; if (!centre) this._touched = true;
    this.plug = null; this.activeCand = null; this.resetAdj();
    const n = this.normal();
    this.prof = this.fitProfile(dirProfile(this.analysis.vox, n));
    const p = this.prof;
    if (centre || this.offset == null || !this.pivot) { this.offset = (p.lo + p.hi) / 2; this.pivot = null; }
    else {
      // rotate around the plane's own pivot point: the plane keeps passing through it
      const want = dot3(n, this.pivot), off = Math.min(p.hi, Math.max(p.lo, want));
      if (off !== want) this.pivot = this.pivot.map((x, i) => x + n[i] * (off - want));
      this.offset = off;
    }
    this.render(); this.pushPlane();
  }

  /** "cut only one part": needs the cut result; the part is picked by a click in the 3D view */
  renderOnly() {
    const row = $('splitOnlyRow'), hint = $('splitOnlyHint'), cb = $('splitOnlyPart'), tx = $('splitOnlyText'); if (!row || !cb) return;
    const on = !!this.result && (this.result.parts || []).length > 0;
    row.hidden = !on; if (!on) { cb.checked = false; if (hint) hint.hidden = true; return; }
    tx.textContent = cb.checked && this.selected != null ? I18n.t('splOnlyOn', { n: this.selected + 1 }) : I18n.t('splOnlyOff');
    if (hint) { hint.hidden = !cb.checked; hint.textContent = this.selected != null ? I18n.t('splOnlyHint') : I18n.t('splOnlyNeed'); }
  }

  /** another cut: a fresh plane on the part the user picked (or the biggest one), along its longest side, through its centre */
  startNextCut() {
    const parts = this.result?.parts; if (!parts?.length || !this.analysis) return;
    const ext = (a) => { const lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30]; for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) { const v = a[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } return { lo, hi, e: [0, 1, 2].map((k) => hi[k] - lo[k]) }; };
    const boxes = parts.map((q) => ext(q.arrays.positions));
    let i = this.selected != null && boxes[this.selected] ? this.selected : 0;
    if (this.selected == null) boxes.forEach((b, k) => { if (b.e[0] * b.e[1] * b.e[2] > boxes[i].e[0] * boxes[i].e[1] * boxes[i].e[2]) i = k; });
    const b = boxes[i];
    this.axis = b.e.indexOf(Math.max(...b.e)); this.tu = 0; this.tv = 0;
    this.pivot = [0, 1, 2].map((k) => (b.lo[k] + b.hi[k]) / 2);
    this.offset = this.pivot[this.axis];
    this.plug = null; this.activeCand = null; this.editIdx = null; this.planeIdle = false; this._to = null;
    this.setTab('cut');
    this.directionChanged();
    this.setMsg(I18n.t('splNextCutMsg', { n: i + 1, axis: I18n.t('splDirAxis' + this.axis) }));
  }

  /** the two in-plane axes the rings turn about: e1 stays put while the plane is turned about it (no gimbal lock, like the slicers' relative rotation) */
  frame() {
    const n = this.normal();
    let e1 = this.e1;
    if (e1) { const k = dot3(e1, n); e1 = e1.map((x, i) => x - n[i] * k); const l = Math.hypot(e1[0], e1[1], e1[2]); e1 = l > 0.3 ? e1.map((x) => x / l) : null; }
    if (!e1) {   // start from the horizontal world axis that lies most in the plane
      const refs = [[1, 0, 0], [0, 0, 1], [0, 1, 0]];
      let best = refs[0]; for (const r of refs) if (Math.abs(dot3(n, r)) < Math.abs(dot3(n, best)) - 1e-6) best = r;
      const k = dot3(best, n); e1 = norm3(best.map((x, i) => x - n[i] * k));
    }
    this.e1 = e1;
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];   // n x e1
    return { n, e1, e2 };
  }

  /** angle between the plane normal and the nearest world axis (0 = straight) */
  tiltAngle(n = this.normal()) { let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(n[i]) > Math.abs(n[k])) k = i; return Math.acos(Math.min(1, Math.abs(n[k]))) / RAD; }

  /** slicer-style gizmo (rings with a degree scale + move arrows) on the pending plane */
  planeGizmo() {
    const rb = $('btnSplitTiltReset'); if (rb) rb.disabled = this.tiltAngle() < 0.5 && Math.abs(this.tu) < 0.5 && Math.abs(this.tv) < 0.5;
    const pb = $('btnSplitPosReset'); if (pb) pb.disabled = this.offset == null || Math.abs(this.offset - this.centreOffset()) < 0.05;
    if (!this.analysis || this.offset == null || this.plug) { this.view.setPlaneRot(null); return; }
    const t = this.tiltAngle();
    const who = this.editIdx != null ? I18n.t('splChipEdit', { n: this.editIdx + 1 }) + ' \u00b7 ' : (this.result ? I18n.t('splChipNew') + ' \u00b7 ' : '');   // with a cut already made, say which plane this is
    this.view.setPlaneChipLabel(who + `${fmtL(this.offset, 1)} mm` + (Math.abs(this.offset - this.centreOffset()) < 0.05 ? ' \u00b7 ' + I18n.t('splCentre') : '') + (t > 0.5 ? ' \u00b7 ' + I18n.t('splTiltedShort', { a: Math.round(t) }) : ''));
    const g = this._g;
    const f = g ? { n: g.n0, e1: g.e1, e2: g.e2 } : this.frame();   // while turning, the rings keep the frame they were grabbed in
    this.view.setPlaneRot({ pivot: this.getPivot(), n: f.n, e1: f.e1, e2: f.e2, key: g ? g.key : null, delta: g ? g.delta : 0, snapped: !!(g && g.snapped), centre: this.centreOffset() });
  }

  /** rotate the grabbed frame by delta degrees about e1 ('a') or e2 ('b') */
  turned(g, delta) {
    const c = Math.cos(delta * RAD), s = Math.sin(delta * RAD), { n0, e1, e2 } = g;
    if (g.key === 'a') return { n: norm3(n0.map((x, i) => x * c - e2[i] * s)), e1 };
    return { n: norm3(n0.map((x, i) => x * c + e1[i] * s)), e1: norm3(e1.map((x, i) => e1[i] * c - n0[i] * s)) };
  }

  /** detents: the exact straight position (normal along a world axis), then tilt angles of 15 degree steps against a world axis, then 15 degree steps of the turn itself */
  snapDelta(g, raw) {
    const keep = g.snapped && Math.abs(raw - g.delta) <= 6 ? g.delta : null;   // magnet: holds until the mouse is 6 degrees past it
    if (keep != null) return { delta: keep, snapped: true };
    let bestAlign = null, bestStep = null;
    for (let d = raw - 4; d <= raw + 4.0001; d += 0.1) {
      const n = this.turned(g, d).n;
      for (let k = 0; k < 3; k++) {
        const ang = Math.acos(Math.min(1, Math.abs(n[k]))) / RAD;
        if (ang < 0.15 && (!bestAlign || Math.abs(d - raw) < Math.abs(bestAlign - raw))) bestAlign = d;
        const m = Math.round(ang / 15) * 15;
        if (m > 0 && m < 90 && Math.abs(ang - m) < 0.1 && (bestStep == null || Math.abs(d - raw) < Math.abs(bestStep - raw))) bestStep = d;
      }
    }
    if (bestAlign != null) return { delta: bestAlign, snapped: true };
    if (bestStep != null) return { delta: bestStep, snapped: true };
    const rel = Math.round(raw / 15) * 15;
    if (Math.abs(rel - raw) <= 3) return { delta: rel, snapped: true };
    return { delta: Math.round(raw * 2) / 2, snapped: false };
  }

  onPlaneRot(e) {
    if (e.phase === 'start') {
      this.getPivot(); const f = this.frame();
      this._g = { key: e.key, n0: f.n, e1: f.e1, e2: f.e2, delta: 0, snapped: false };
      return;
    }
    const g = this._g; if (!g) return;
    if (e.phase === 'end') { this._g = null; this.planeGizmo(); return; }
    if (e.phase !== 'move') return;
    const r = this.snapDelta(g, e.delta);
    g.delta = r.delta; g.snapped = r.snapped;
    const t = this.turned(g, r.delta);
    let n = t.n;
    // exactly straight when it is (within a hair) along a world axis
    for (let k = 0; k < 3; k++) if (Math.abs(n[k]) > 0.99999) { n = [0, 0, 0]; n[k] = Math.sign(t.n[k]) || 1; }
    this.e1 = t.e1;
    this.setNormal(n);
  }

  /** take a plane normal over from the rings: base axis + two angles stay in sync (sliders, labels) */
  setNormal(n) {
    this.getPivot(); this._noteTiltOrigin();
    const a = anglesFrom(n, dot3(n, this.pivot));
    this.axis = a.axis; this.tu = a.tu; this.tv = a.tv;
    this.directionChanged();
  }

  /** finds the longest straight 90 degree inside edge (two walls meeting, along a world axis) and puts a straight (butt) cut plane through it, so one wall ends at the other's face */
  snapToCorner() {
    const g = this.geom; if (!this.analysis || !g) return;
    if (this.parked()) { this.setMsg(I18n.t('splParkedHint'), 'warn'); return; }
    const pa = g.getAttribute('position'), ix = g.index, key = (i) => `${Math.round(pa.getX(i) * 100)},${Math.round(pa.getY(i) * 100)},${Math.round(pa.getZ(i) * 100)}`;
    const tris = ix ? ix.count / 3 : pa.count / 3, vi = (t, k) => (ix ? ix.getX(t * 3 + k) : t * 3 + k);
    const P = (i) => [pa.getX(i), pa.getY(i), pa.getZ(i)], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
    const T = [], E = new Map();
    for (let t = 0; t < tris; t++) {
      const v = [0, 1, 2].map((k) => vi(t, k)), p = v.map(P), nn = cross(sub(p[1], p[0]), sub(p[2], p[0])), ar = Math.hypot(...nn); if (ar < 1e-9) { T.push(null); continue; }
      T.push({ p, n: nn.map((x) => x / ar), k: v.map(key) });
      for (let k = 0; k < 3; k++) { const a = T[t].k[k], b = T[t].k[(k + 1) % 3], id = a < b ? `${a}|${b}` : `${b}|${a}`; (E.get(id) || E.set(id, []).get(id)).push([t, k]); }
    }
    const groups = new Map();
    for (const l of E.values()) {
      if (l.length !== 2) continue;
      const [[t1, k1], [t2]] = l, A = T[t1], B = T[t2]; if (!A || !B || Math.abs(dot(A.n, B.n)) > 0.02) continue;
      const e0 = A.p[k1], e1 = A.p[(k1 + 1) % 3], dv = sub(e1, e0), len = Math.hypot(...dv); if (len < 1) continue;
      const u = unit(dv), ax = u.findIndex((x) => Math.abs(x) > 0.999); if (ax < 0) continue;
      const v3 = A.p[(k1 + 2) % 3]; if (!(dot(B.n, sub(v3, e0)) > 1e-4)) continue;   // inside corner (reflex edge)
      const nA = A.n.map((x) => Math.round(x * 100) / 100), nB = B.n.map((x) => Math.round(x * 100) / 100);
      if (![nA, nB].every((q) => q.some((x) => Math.abs(x) > 0.99))) continue;   // walls along the axes
      const gk = `${ax}|${nA}|${nB}|${Math.round(e0[(ax + 1) % 3] * 10)}|${Math.round(e0[(ax + 2) % 3] * 10)}`, o = groups.get(gk) || groups.set(gk, { len: 0, nA: A.n, nB: B.n, p: e0 }).get(gk); o.len += len;
    }
    let best = null; for (const o of groups.values()) if (!best || o.len > best.len) best = o;
    if (!best || best.len < 4) { this.setMsg(I18n.t('splCornerNone'), 'warn'); return; }
    // both wall faces are possible cut planes: take the one where the seam (the model's section just beside the plane) is the smaller wall end, so the cut sits on the wall's face and does not run through the rest of the model
    const area = (nn) => { const k = nn.findIndex((x) => Math.abs(x) > 0.9), sg = Math.sign(nn[k]), pr = sectionProfile(pa.array, ix ? ix.array : null, k, 800); if (!pr.dz) return Infinity; const i = Math.floor(((sg > 0 ? 1 : -1) * 0 + (dot(nn, best.p) + sg * Math.max(0.3, pr.dz * 1.5) - pr.lo)) / pr.dz); return pr.area[Math.max(0, Math.min(pr.n - 1, i))]; };
    const aA = area(unit(best.nA)), aB = area(unit(best.nB)), n = unit(aA < aB * 0.99 ? best.nA : best.nB); this.setNormal(n); this.setOffset(dot(n, best.p));
    this.setMsg(I18n.t('splCornerOk'), 'ok');
  }

  /** centre of the model along the plane normal: the "Mitte" position */
  centreOffset() { const b = this.view.bbox, n = this.normal(); return b ? dot3(n, [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2]) : 0; }

  /** remember where the plane stood before it was turned: "tilt to 0" brings it back exactly there, even if it was moved while turned */
  _noteTiltOrigin() { if (!this._to && Math.abs(this.tu) < 0.5 && Math.abs(this.tv) < 0.5 && this.pivot) this._to = { pivot: this.pivot.slice(), axis: this.axis }; }

  /** a cut exists and no plane is open: the plane controls would silently start a stray second plane, so they stay off */
  parked() { return !!(this.planeIdle && this.result && this.editIdx == null); }

  resetTilt() {
    if (this.parked()) return;
    this.getPivot(); const a = anglesFrom(this.normal(), 0); this.axis = a.axis; this.tu = 0; this.tv = 0; this.e1 = null;
    if (this._to && this._to.axis === this.axis) this.pivot = this._to.pivot.slice();
    this._to = null; this.directionChanged();
  }

  /** the plane back to the middle of the model (angle stays) */
  resetPos() { const p = this.profile(); if (!p) return; const n = this.normal(), piv = this.getPivot(); const c = this.centreOffset(); this.pivot = piv.map((x, i) => x + n[i] * (c - dot3(n, piv))); this.offset = c; this._to = null; this.setOffset(c); }

  resetAllArmed() {
    const b = $('btnSplitReset'); if (!b) return;
    if (!b.dataset.armed) {
      b.dataset.armed = '1'; b.textContent = I18n.t('splResetAll2');
      clearTimeout(this._armT); this._armT = setTimeout(() => { delete b.dataset.armed; b.textContent = I18n.t('splResetAll'); }, 4000);
      return;
    }
    clearTimeout(this._armT); delete b.dataset.armed; b.textContent = I18n.t('splResetAll');
    this.recompute([]);
  }

  /** the point the plane turns around: where the plane passes the model centre (follows when the plane is moved) */
  getPivot() {
    if (!this.pivot) {
      const n = this.normal(), b = this.view.bbox;
      const c = b ? [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2] : [0, 0, 0];
      const k = (this.offset ?? dot3(n, c)) - dot3(n, c);
      this.pivot = c.map((x, i) => x + n[i] * k);
    }
    return this.pivot;
  }

  setAxis(a) {
    if (!this.analysis) return;
    if (this.parked()) { this.setMsg(I18n.t('splParkedHint'), 'warn'); return; }
    this.getPivot(); this._to = null;
    this.axis = a; this.tu = 0; this.tv = 0; this.e1 = null;
    this.directionChanged();
  }

  setTilt(key, deg) {
    if (!this.analysis || !Number.isFinite(deg)) return;
    if (this.parked()) { this.setMsg(I18n.t('splParkedHint'), 'warn'); return; }
    this.getPivot(); this._noteTiltOrigin();
    this[key] = Math.max(-90, Math.min(90, deg));
    this.directionChanged();
  }

  setOffset(v, from = null) {
    const p = this.profile(); if (!p) return;
    if (this.parked()) { this.setMsg(I18n.t('splParkedHint'), 'warn'); return; }
    this.plug = null; this.activeCand = null; this.planeIdle = false; this._touched = true; this.updateDragHint();
    const piv = this.getPivot(), n = this.normal();
    this.offset = Math.min(p.hi, Math.max(p.lo, v));
    if (Math.abs(this.offset - v) > 1e-6) { this._clampMsg = true; this.setMsg(I18n.t('splPosClamped', { lo: fmtL(p.lo, 1), hi: fmtL(p.hi, 1) }), 'warn'); }
    else if (this._clampMsg) { this._clampMsg = false; this.setMsg(null); }
    this.pivot = piv.map((x, i) => x + n[i] * (this.offset - dot3(n, piv)));
    this.renderPosition(from);
    this.renderChart();
    this.pushPlane();
  }

  pushPlane() {
    if (!this.analysis || this.offset == null) { this.view.showPlane(null); this.view.setPreview(null); return; }
    if (this.planeIdle && this.result) { this.view.showPlane(null); this.view.setPlaneRot(null); this.view.setPreview(null); return; }
    const cut = this.pendingCut();
    this.renderSection();
    this.view.showPlane({ ...cut, pivot: this.plug ? null : this.getPivot() });
    this.planeGizmo();
    const hasParts = this.analysis.candidates.some((q) => q.cut && q.cut.plug);
    // before any cut is applied: show every detected part in its own colour (the rest of the model gets its own colour too); the two-tone plane preview only for a hand-moved plane
    this.view.setPreview(this.result || (hasParts && this.activeCand != null) ? null : cut);
    this.view.setRegionColors(this.result ? [] : this.analysis.candidates, this.activeCand);
    this.view.showCandidates(this.analysis.candidates, this.activeCand);
  }

  /** make a suggestion the pending cut (not applied yet) */
  pickCandidate(c) {
    const a = anglesFrom(c.n, c.d);
    this.axis = a.axis; this.tu = a.tu; this.tv = a.tv; this.pivot = null; this.e1 = null;
    this.prof = this.fitProfile(dirProfile(this.analysis.vox, normalFrom(a.axis, a.tu, a.tv)));
    this.offset = Math.min(this.prof.hi, Math.max(this.prof.lo, a.d));
    this.plug = c.cut.plug ? c : null;
    this.activeCand = c.id; this.planeIdle = false;
    this.resetAdj();
  }

  /** hover a suggestion (list row or 3D chip): that part is shown strong, the others dimmed */
  hoverCandidate(id) {
    if (!this.analysis) return;
    const list = this.analysis.candidates;
    this.view.setRegionColors(list, id != null ? id : this.activeCand);
    this.view.showCandidates(list, id != null ? id : this.activeCand);
  }

  useCandidate(id) {
    const c = this.analysis?.candidates.find((x) => x.id === id); if (!c) return;
    this.pickCandidate(c);
    this.render();
    this.pushPlane();
  }

  // ---------------------------------------------------------------------------------------------- cuts
  connector() {
    const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
    return {
      ...DEFAULT_CONNECTOR,
      enabled: !!$('splitDowelOn')?.checked,   // per seam: cut.join decides whether the automatic joints apply
      diameter: num('splitDia', 5), length: num('splitLen', 16), clearance: num('splitClr', 0.2), pegAir: Math.max(0, num('splitPegAir', 0.5)),
      wall: Math.max(1.2, num('splitWall', 1.2)), count: Math.round(num('splitCount', 0)),
      minDiameter: Math.min(num('splitDia', 5), 2), minWall: num('splitMinWall', 0), joint: ($('splitJoint')?.value || 'none'), zinkRelief: Math.max(0, Math.min(0.8, num('splitZinkRelief', 0.25))), zinkCount: Math.round(num('splitZinkCount', 0)), zinkWidth: num('splitZinkWidth', 0), zinkDepth: num('splitZinkDepth', 0), zinkAngle: $('splitZinkForm')?.value === 'finger' ? 0 : num('splitZinkAngle', 9.5), zinkDir: $('splitZinkDir')?.value || 'auto', lapDepth: num('splitLapDepth', 3), lapWidth: num('splitLapWidth', 0), tongueDepth: num('splitTongueDepth', 3), tongueWidth: num('splitTongueWidth', 0),
      ...this.insertOpts(),
      connectors: this.conns.map((q) => ({ id: q.id, cut: q.cut, p: q.p, type: q.type, w: q.w, l: q.l, rot: q.rot, h: q.h, t: q.t, fixed: q.fixed, c: q.c, wall: q.wall })), fused: !!$('splitFused')?.checked, pegSide: $('splitPegSide')?.value || 'high', separate: !!$('splitSeparate')?.checked,
    };
  }

  async applyCut() {
    if (!this.analysis || this.busy) return;
    if (this.planeIdle && this.result && this.editIdx == null) { this.startNextCut(); return; }   // the plane is parked: the button asks for the next one
    const p = this.pendingCut();
    const cut = { n: p.n.map((x) => Math.round(x * 1e5) / 1e5), d: Math.round(p.d * 100) / 100 };
    cut.d0 = cut.d;   // where the cut was first made: the per-cut reset goes back here
    if (p.plug) cut.plug = p.plug;
    const c = this.plug || this._pb;
    cut.meta = c ? { kind: 'plug', centroid: c.centroid, height: p.plug.height } : { kind: 'plane' };
    if ($('splitOnlyPart')?.checked && this.result) {
      const q = this.selected != null ? this.result.parts[this.selected] : null;
      if (!q) { this.setMsg(I18n.t('splOnlyNeed'), 'warn'); return; }
      cut.target = interiorPoint(q.arrays.positions, q.arrays.indices).map((x) => Math.round(x * 1000) / 1000);
      cut.targetC = centroidOfArrays(q.arrays.positions, q.arrays.indices).map((x) => Math.round(x * 1000) / 1000);
      cut.meta = { ...(cut.meta || {}), part: this.selected + 1 };
    }
    const ei = this.editIdx;
    if (ei != null && this.cuts[ei] && this.cuts[ei].grid) cut.grid = { ...this.cuts[ei].grid };   // the seam keeps its own grid when its cut is edited
    cut.join = (ei != null && this.cuts[ei] && this.cuts[ei].join) || 'auto';   // how this seam is joined: kept when the cut is edited
    if (ei != null && this.cuts[ei]) { cut.d0 = this.cuts[ei].d0 ?? cut.d; if (this.cuts[ei].target) { cut.target = this.cuts[ei].target; cut.targetC = this.cuts[ei].targetC; cut.meta = { ...(cut.meta || {}), part: this.cuts[ei].meta?.part }; } }
    if (this.cuts.some((k, j) => j !== ei && !k.target && !cut.target && !k.plug === !cut.plug && Math.abs(dot3(k.n, cut.n)) > 0.9995 && Math.abs(k.d * Math.sign(dot3(k.n, cut.n)) - cut.d) < 0.05)) { this.setMsg(I18n.t('splCutDup'), 'warn'); return; }
    const saved = { conns: this.conns, sel: this.connSel };
    if (ei != null && this.cuts[ei]) {   // edit: the changed cut replaces the old one; its hand-placed connectors belong to the old seam and go
      this.conns = this.conns.filter((q) => q.cut !== ei); this._seam.clear();
      if (!this.conns.some((q) => q.id === this.connSel)) this.connSel = null;
    }
    const need = ei != null && this.cuts[ei] ? ei : this.cuts.length;   // the new/changed cut must really cut something
    const ok = await this.recompute(ei != null && this.cuts[ei] ? this.cuts.map((k, j) => (j === ei ? cut : k)) : [...this.cuts, cut], { loud: true, need });
    if (!ok && this.result) { this.conns = saved.conns; this.connSel = saved.sel; this.render(); } // commits only on success; on failure the previous state and the message stay
    if (ok) { this.editIdx = null; this.planeIdle = true; this.render(); this.pushPlane(); this.syncCutHandles(true); }
    if (ok && this.result && !this.view.bedOn && Number($('splitExplode')?.value || 0) === 0) this.view.pulseExplode();   // the parts briefly move apart: the cut is visible
  }

  onCutEdit(e) {
    if (e.i === 'new') { if (e.phase === 'move') this.setOffset(e.d); return; }
    if (e.phase === 'select') { this.selectCut(e.i); return; }
    if (e.phase === 'blocked') {   // dragged an applied cut: show where editing starts
      this.selectCut(e.i); this.setMsg(I18n.t('splEditFirst'), 'warn');
      const bt = document.querySelector('#splitCutList li.is-active .sl-edit');
      if (bt) { bt.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); bt.classList.add('is-attn'); setTimeout(() => bt.classList.remove('is-attn'), 2600); }
      return;
    }
    if (e.phase === 'move') {
      const inp = document.querySelector(`#splitCutList input[data-cut="${e.i}"]`); if (inp) inp.value = fmt(e.d, 1);
      return;
    }
    if (e.phase === 'end') { this.cutSel = e.i; this.moveCut(e.i, e.d); }
  }

  /** load an applied plane cut into the plane (rings, arrows, sliders) to change it; "apply" then replaces it */
  editCut(i) {
    const c = this.cuts[i]; if (!c || this.busy || !this.analysis) return;
    if (c.plug) { this.setMsg(I18n.t('splEditPlug'), 'warn'); return; }
    const a = anglesFrom(c.n, c.d);
    this.axis = a.axis; this.tu = a.tu; this.tv = a.tv; this.pivot = null; this.plug = null; this.activeCand = null;
    this.prof = this.fitProfile(dirProfile(this.analysis.vox, normalFrom(a.axis, a.tu, a.tv)));
    this.offset = Math.min(this.prof.hi, Math.max(this.prof.lo, a.d));
    this.editIdx = i; this.cutSel = null; this.planeIdle = false;
    this.resetAdj(); this.setTab('cut'); this.render(); this.pushPlane(); this.syncCutHandles(true);
    setTimeout(() => $('splitCutList')?.querySelector('li.is-editing')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);   // the card with its "apply" button comes into view
    const nc = this.conns.filter((q) => q.cut === i).length;
    this.setMsg(nc ? [I18n.t('splEditMsg', { n: i + 1 }), I18n.t('splEditConnLoss', { n: nc })] : I18n.t('splEditMsg', { n: i + 1 }), nc ? 'warn' : null);
  }

  cancelEdit() { this.editIdx = null; this.planeIdle = true; this.setMsg(null); this.render(); this.pushPlane(); this.syncCutHandles(true); }

  selectCut(i) { this.cutSel = i; this.renderCuts(); this.syncCutHandles(true); }

  /** plane cuts get a plane + number chip in the 3D view (drag it); not shown while placing connectors or on the export step */
  syncCutHandles(force = false) {
    const tab = $('splitRight')?.dataset.active || 'cut';
    const on = !!this.result && !this.connMode && tab !== 'export';
    this.view.setPlaneChipOff(tab !== 'cut' || this.connMode);   // the cutting plane with its handles belongs to the Schnitt step only
    const list = on ? this.cuts.map((c, i) => ({ i, n: c.n, d: c.d, plug: !!c.plug })).filter((c) => !c.plug && c.i !== this.editIdx) : [];
    const key = JSON.stringify([list, this.cutSel, this.view.parts.length, this.editIdx]);
    if (!force && key === this._cutKey) return;
    this._cutKey = key;
    this.view.setCutHandles(list, this.cutSel);
  }

  /** move a plane cut to a new offset: its hand-placed connectors are dropped (their seam moved), then everything is recomputed */
  moveCut(i, d) {
    const c = this.cuts[i]; if (!c || c.plug || !Number.isFinite(d)) return;
    if (this.busy) { this._queued = () => this.moveCut(i, d); return; }   // released while a calculation runs: do it right after
    const nd = Math.round(d * 100) / 100;
    if (Math.abs(nd - c.d) < 0.01) { this.renderCuts(); this.syncCutHandles(true); return; }
    const saved = { conns: this.conns, sel: this.connSel };
    this.conns = this.conns.filter((q) => q.cut !== i); this._seam.clear();
    if (!this.conns.some((q) => q.id === this.connSel)) this.connSel = null;
    this.recompute(this.cuts.map((k, j) => (j === i ? { ...k, d: nd } : k)), { loud: true }).then((ok) => { if (!ok && this.result) { this.conns = saved.conns; this.connSel = saved.sel; this.render(); } });
  }

  removeCut(i) {
    this.cutSel = null; this.editIdx = null;
    // connectors belong to a cut: theirs go with it, the later ones move up
    const saved = { conns: this.conns, sel: this.connSel };
    this.conns = this.conns.filter((q) => q.cut !== i).map((q) => (q.cut > i ? { ...q, cut: q.cut - 1 } : q));
    if (!this.conns.some((q) => q.id === this.connSel)) this.connSel = null;
    this._seam.clear();
    this.recompute(this.cuts.filter((_, k) => k !== i), { loud: true }).then((ok) => { if (!ok && this.result) { this.conns = saved.conns; this.connSel = saved.sel; this.render(); } });
  }

  /** is the model ready to be cut? (the worker builds the solid while the analysis runs) */
  async ensureSolid() {
    if (this.jobs.ok && this.solidP) { const r = await this.solidP; if (r && r.ok) return true; if (r && !r.ok) return false; }
    return this.ensureMainSolid();
  }

  /** the solid in this thread: only for the fallback without workers */
  async ensureMainSolid() {
    if (this.solid) return true;
    if (!this.W) {
      const { loadManifold } = await import('./csg.js?v=2.0.0');
      this.W = await loadManifold();
    }
    const { pos, idx } = this.getArrays();
    const indices = idx ? Uint32Array.from(idx) : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
    const r = buildSolid(this.W, new Float32Array(pos), indices);
    if (!r.solid) return false;
    this.solid = r.solid;
    return true;
  }

  /** cut the model: in the worker; the pieces come back as {arrays, cutFaces} */
  async runCut(cuts, connector) {
    if (this.jobs.ok && !this.solid) {
      try { return await this.jobs.cut(cuts, connector); }
      catch (e) { if (String(e.message) === 'cancelled' || this.jobs.ok) throw e; /* workers gave up: continue in this thread */ }
    }
    if (!(await this.ensureMainSolid())) throw new Error(I18n.t('splNotSolid'));
    const res = cutSolid(this.W, this.solid, cuts, connector);
    const parts = res.parts.map((p) => { const arrays = toArrays(p.solid); p.solid.delete?.(); return { arrays, cutFaces: p.cutFaces }; });
    return { ...res, parts };
  }

  /** Re-run the whole cut list. Returns false when nothing sensible came out (the caller reverts). */
  async recompute(cuts = this.cuts, opts = {}) {
    cuts.forEach((c) => { if (!c.join) c.join = 'auto'; });
    const token = this.token;
    if (!cuts.length) {
      this.cuts = []; this.conns = []; this.connSel = null; this.setConnMode(false); this.editIdx = null; this.planeIdle = false;
      this.result = null; this.selected = null; this.reached = 0;
      this.view.setParts([], []); this.view.setJointMarks([]); this.view.setWarnMarks([]); this.view.showGhost(null); this.setTab('cut');
      this.setMsg(null);
      this.render(); this.pushPlane();
      return true;
    }
    this.busy = true; this.setMsg(I18n.t('splBusy'));
    const bigCut = (this.geom?.index ? this.geom.index.count / 3 : 0) > 20000;
    // an explicit cut always shows the work overlay (also on small models), live connector changes only when it is slow anyway
    const showCut = bigCut || !!opts.loud; const t0 = performance.now();
    if (showCut) { this.app.beginLoading({ title: I18n.t('splCutTitle'), name: this.app.currentFileName || '', desc: I18n.t('splCutDesc'), pct: null }); await this.app.nextPaint(); }
    await tick();
    let out = null, good = true;
    try {
      if (!(await this.ensureSolid())) {
        this.setMsg(I18n.t('splNotSolid'), 'err', true);
        good = false;
      } else {
        const res = await this.runCut(cuts, this.connector());
        if (opts.need != null && !(res.effects[opts.need] > 0)) {
          this.setMsg(I18n.t('splCutNoEffect'), 'warn'); good = false;
        } else if (res.parts.length < 2) {
          this.setMsg(I18n.t('splDoneNone'), 'warn'); good = false;
        } else if (res.parts.length > MAX_PARTS) {
          this.setMsg(I18n.t('splMaxParts'), 'warn'); good = false;
        } else {
          out = { parts: res.parts, dowels: res.dowels, warnings: res.warnings, joints: res.joints || [], effects: res.effects };
          if (out.dowels.length && !this.W) { const { loadManifold } = await import('./csg.js?v=2.0.0'); this.W = await loadManifold(); }   // the dowel list/export builds small solids in this thread
        }
      }
    } catch (e) {
      console.error('split failed', e);
      this.setMsg(String(e.message || e), 'err'); good = false;
    }
    this.busy = false; this._fab && this.renderFab(this._fab);
    if (showCut) this.app.endLoading(Math.max(300, 900 - (performance.now() - t0)));
    if (token !== this.token) return false;
    if (out) {
      this.cuts = cuts;
      this.result = out; this.selected = null; this.partOrient = {}; this._orCache = new Map();
      this.view.setParts(out.parts.map((p) => p.arrays), out.dowels);
      this.view.setExplode(Number($('splitExplode')?.value || 0) / 100);
      this.autoDirty = false; this.updateBed();
      this.view.setJointMarks(out.joints || []);
      this.renderInsertInfo(); this.renderJointPreview();   // the preview takes the real values (piece with the insert, screw length) from the fresh result
      const msgs = [I18n.t('splDone', { n: out.parts.length })];
      // the same warning of one cut (e.g. one per thin wall) is shown once with a count
      const seen = new Map();
      for (const w of out.warnings) { const k = `${w.code}:${w.cut}:${w.id ?? ''}`; const e = seen.get(k); if (e) e.n++; else seen.set(k, { w, n: 1 }); }
      // connector warnings are shown once, in the box of the Verbinden step; the top message keeps only the rest
      const CONN_CODES = ['connWallSkip', 'connectorPierces', 'connShortened', 'connClash', 'connClashSkip', 'jointClash', 'jointClashSkip', 'connNoDepth', 'jointNoRoom', 'jointTooSmall', 'insertNoRoom', 'insertTooSmall', 'insertHollow', 'insertHeadSkip', 'insertScrewShort', 'insertScrewLong', 'insertLoose', 'diameterReduced', 'jointDepthLimited', 'jointWidthLimited', 'connWallMoved'];
      const rest = [...seen.values()].filter(({ w }) => !CONN_CODES.includes(w.code));
      for (const { w, n } of rest) msgs.push(this.warnText(w) + (n > 1 ? ` (×${n})` : ''));
      this.setMsg(rest.length ? msgs : null, rest.length ? 'warn' : null);   // "N parts" alone repeats the guide card title
      // effective (shortened) length of hand-placed connectors: the 3D ghost and the list show what is really built
      for (const c of this.conns) c.fit = null;
      for (const w of out.warnings) if ((w.code === 'connShortened' || w.code === 'connClash') && w.fit) { const c = this.conns.find((q) => q.id === w.id); if (c) c.fit = w.fit; }
      // a connector that was nudged inwards keeps that position: the marker and the list follow the real placement
      let movedAny = false;
      for (const w of out.warnings) if (w.code === 'connWallMoved' && w.to) { const c = this.conns.find((q) => q.id === w.id); if (c) { c.p = w.to; movedAny = true; (this._wallNotes = this._wallNotes || new Map()).set(c.id, { p: w.to, text: this.warnText(w) }); } }
      if (movedAny) { this.refreshConnView?.(); this.renderConnList?.(); }
      // connector problems belong right where the connectors are placed (Verbinden tab), not only in the left column
      const cw = $('splitConnWarn');
      if (cw) {
        const texts = [...seen.values()].filter(({ w }) => w.code !== 'connWallMoved' && CONN_CODES.includes(w.code)).map(({ w }) => this.warnText(w));
        // "was moved inwards" stays visible until the user changes that connector again (the next calculation no longer needs to move it)
        for (const [id, nt] of (this._wallNotes || new Map())) { const c = this.conns.find((q) => q.id === id); if (c && c.p === nt.p) texts.push(nt.text); else this._wallNotes.delete(id); }
        cw.textContent = '';
        if (texts.length) { const st = document.createElement('strong'); st.textContent = I18n.t('splConnWarnT'); cw.appendChild(st); texts.forEach((t) => { const p = document.createElement('p'); p.textContent = t; cw.appendChild(p); }); }
        cw.hidden = !texts.length;
      }
      this.pushWarnMarks(out.warnings, cw?.hidden === false);
      for (const kind of ['lap', 'tongue']) {   // kleine Info direkt am Feld (je Verbindung eigene): begrenzt, sonst die aktuelle Breite
        const wl = $(kind === 'lap' ? 'splitLapWidthMsg' : 'splitTongueWidthMsg'); if (!wl) continue;
        const e = out.warnings.find((w) => w.code === 'jointWidthLimited' && (w.kind || 'tongue') === kind);
        const ws = (out.joints || []).filter((j) => j.kind === kind && j.width != null).map((j) => j.width);
        const lim = !!e, any = ws.length > 0, lo = Math.min(...ws), hi = Math.max(...ws);
        wl.hidden = !lim && !any; wl.classList.toggle('is-warn', lim);
        wl.textContent = lim ? I18n.t('splWidthLimitedInline', { d: fmtL(e.value) })
          : any ? I18n.t(parseFloat($(kind === 'lap' ? 'splitLapWidth' : 'splitTongueWidth')?.value) > 0 ? 'splWidthNow' : 'splWidthNowAuto', { d: lo === hi ? fmtL(lo) : `${fmtL(lo)}–${fmtL(hi)}` }) : '';
      }
      const ck = $('splitCheck');
      if (ck) {
        ck.textContent = '';
        const t = document.createElement('strong'); t.textContent = I18n.t('splChkT'); ck.appendChild(t);
        const p = document.createElement('p'); p.textContent = '✓ ' + I18n.t('splChkOk');
        if (!cw || cw.hidden) { ck.appendChild(p); ck.hidden = false; } else ck.hidden = true;
      }
      // stay where the user is: going on to the connectors is his decision (guide button)
    }
    this.renderAutoStatus(); this.render(); this.pushPlane();
    const q = this._queued; this._queued = null; if (q) setTimeout(q, 0);
    return good;
  }

  /** warnings of connectors and joints as "!" chips in the 3D view: at the connector (hand-placed) or in the middle of the seam */
  pushWarnMarks(warnings, _hasBox) {
    const IGNORE = new Set(['connWallMoved', 'shardsDropped']);
    const groups = new Map();
    for (const w of warnings || []) {
      if (IGNORE.has(w.code) || !(w.cut >= 0) || !this.cuts[w.cut]) continue;
      let pos = null;
      const c = w.id != null ? this.conns.find((q) => q.id === w.id) : null;
      if (c?.p) pos = c.p;
      else if (this.view.bbox) {
        const pl = planeOf(this.cuts[w.cut]), ctr = this.view.bbox.getCenter(new THREE.Vector3()), k = ctr.x * pl.n[0] + ctr.y * pl.n[1] + ctr.z * pl.n[2] - pl.d;
        pos = [ctr.x - pl.n[0] * k, ctr.y - pl.n[1] * k, ctr.z - pl.n[2] * k];
      }
      if (!pos) continue;
      const key = c?.p ? `c${c.id}` : `s${w.cut}`;
      const g = groups.get(key) || { pos, texts: [], seen: new Set(), dx: c?.p ? 0 : 40 };   // a seam-level warning sits beside the seam chip, not on it
      const t = this.warnText(w); if (!g.seen.has(t)) { g.seen.add(t); g.texts.push(t); }
      groups.set(key, g);
    }
    this.view.setWarnMarks([...groups.values()].map(({ pos, texts, dx }) => ({ pos, texts, dx })));
  }

  warnText(w) {
    const key = { jointTooSmall: 'splWarnTooSmall', diameterReduced: 'splWarnReduced', jointNoRoom: 'splWarnNoRoom', jointWidthLimited: 'splWarnWidthLimited', noSection: 'splWarnNoSection', cutNoEffect: 'splWarnNoEffect', shardsDropped: 'splWarnShards', wallTooThin: 'splWarnThin', collarUsed: 'splWarnCollar', lapUsed: 'splWarnLap', tongueUsed: 'splWarnTongue', connectorPierces: 'splWarnPierce', connWallMoved: 'splWarnWallMoved', connWallSkip: 'splWarnWallSkip', connShortened: 'splWarnShort', connNoDepth: 'splWarnNoDepth', jointDepthLimited: 'splWarnDepthLim', zinkFail: 'splWarnZinkFail', eckeFail: 'splWarnEckeFail', eckeShape: 'splWarnEckeShape', zinkAdjusted: 'splWarnZinkAdj', connClash: 'splWarnClash', connClashSkip: 'splWarnClashSkip', jointClash: 'splWarnJClash', jointClashSkip: 'splWarnJClashSkip', insertNoRoom: 'splWarnInsRoom', insertTooSmall: 'splWarnInsSmall', insertHollow: 'splWarnInsHollow', insertHeadSkip: 'splWarnInsHead', insertScrewShort: 'splWarnInsShort', insertScrewLong: 'splWarnInsLong', insertLoose: 'splWarnInsLoose' }[w.code];
    return key ? I18n.t(key, { c: w.cut + 1, d: w.value != null ? fmtL(w.value) : '', n: w.id != null ? (this.conns.findIndex((q) => q.id === w.id) + 1) : '' }) : w.code;
  }

  // ---------------------------------------------------------------------------------------------- selection / dims
  selectPart(i) {
    this.selected = i;
    this.view.highlightPart(i == null ? -1 : i);
    this.renderParts();
    this.syncOrientSelect();
  }

  syncOrientSelect() {
    const sel = $('splitPartOrient'); if (!sel) return;
    sel.disabled = this.selected == null || !this.result;
    sel.value = this.selected == null ? 'auto' : (this.partOrient[this.selected] || ($('splitOrient')?.checked ? 'auto' : 'orig'));
    const l = $('splitPartOrientLabel'); if (l) l.textContent = this.selected == null ? I18n.t('splOrPickHint') : I18n.t('splOrOf', { n: this.selected + 1 });
    this.renderOrientList();
  }

  /** every way the selected part can lie on the bed, with size, contact area and fit; click = use it, hover = ghost preview */
  renderOrientList() {
    const host = $('splitOrientList'); if (!host) return;
    const i = this.selected, part = this.result && i != null ? this.result.parts[i] : null;
    host.textContent = '';
    const btn = $('splitOrientBtn'); if (btn) { btn.textContent = ''; btn.disabled = !part; }
    if (!part) {
      if (btn) { const t = document.createElement('span'); t.className = 'orient-name'; t.textContent = I18n.t('splOrNone'); const m = document.createElement('small'); m.textContent = I18n.t('splOrPickHint'); btn.append(t, m); }
      return;
    }
    const L = this.layoutBed(), cur = this.partOrient[i] || ($('splitOrient')?.checked ? 'auto' : 'orig');
    const f1 = (n) => (Math.round(n * 10) / 10).toLocaleString(I18n.currentLang === 'en' ? 'en-US' : 'de-DE');
    for (const m of ['auto', 'orig', '-y', '+y', '-x', '+x', '-z', '+z']) {
      const o = this.orientedPart(i, m);
      if (o.contact == null) {   // area of the faces that lie on the bed (within 0.05 mm of it)
        let a = 0; const idx = part.arrays.indices, P = o.pos;
        for (let t = 0; t < idx.length; t += 3) {
          const A = idx[t] * 3, B = idx[t + 1] * 3, C = idx[t + 2] * 3;
          if (P[A + 1] > 0.05 || P[B + 1] > 0.05 || P[C + 1] > 0.05) continue;
          const ux = P[B] - P[A], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vz = P[C + 2] - P[A + 2];
          a += Math.abs(ux * vz - uz * vx) / 2;
        }
        o.contact = a;
      }
      const fits = o.w <= L.bx + 1e-6 && o.d <= L.by + 1e-6 && o.h <= L.bh + 1e-6;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'orient-opt' + (fits ? '' : ' bad'); b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(m === cur)); b.dataset.mode = m;
      const t = document.createElement('span'); t.className = 'orient-name'; t.textContent = I18n.t('splOr_' + m);
      const meta = document.createElement('small'); meta.textContent = I18n.t('splOrMeta', { w: f1(o.w), d: f1(o.d), h: f1(o.h), a: f1(o.contact / 100) }) + (fits ? '' : ' · ' + I18n.t('splOrNoFit'));
      b.append(t, meta);
      host.appendChild(b);
      if (m === cur && btn) { const t2 = t.cloneNode(true), m2 = meta.cloneNode(true); btn.append(t2, m2); }
    }
  }

  /** rotation that puts the chosen side of part i on the bed (Y-up, bed = y 0) */
  partMode(i) { return this.partOrient[i] || ($('splitOrient')?.checked ? 'auto' : 'orig'); }
  partRot(i, mode) {
    const p = this.result.parts[i], m = mode || this.partMode(i);
    if (m === 'auto') return printRotation(p.cutFaces);
    if (m === 'orig') return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const v = [0, 0, 0]; v['xyz'.indexOf(m[1])] = m[0] === '+' ? 1 : -1;
    return rotationBetween(v, [0, -1, 0]);
  }
  /** oriented copy of part i: standing on y = 0, centred in x/z */
  orientedPart(i, mode) {
    const m0 = mode || this.partMode(i);
    const key = `${i}|${m0}`;
    let o = this._orCache.get(key);
    if (!o) {
      const pos = orientForPrint(this.result.parts[i].arrays.positions, this.partRot(i, m0), true);
      let mx = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < pos.length; k += 3) for (let c = 0; c < 3; c++) if (pos[k + c] > mx[c]) mx[c] = pos[k + c];
      o = { pos, w: mx[0] * 2, h: mx[1], d: mx[2] * 2 };
      this._orCache.set(key, o);
    }
    return o;
  }
  partDims(p) {
    const o = this.orientedPart(this.result.parts.indexOf(p));
    return { x: o.w, y: o.h, z: o.d };
  }

  /** every part (and every dowel copy) flat on the bed, side by side; what does not fit goes onto a further plate */
  layoutBed() {
    const bx = parseFloat($('splitBedX')?.value) || 220, by = parseFloat($('splitBedZ')?.value) || 220, bh = parseFloat($('splitBedY')?.value) || 250;
    const items = this.result.parts.map((p, i) => { const o = this.orientedPart(i); return { kind: 'part', part: i, pos: o.pos, idx: p.arrays.indices, w: o.w, d: o.d, h: o.h }; });
    for (const dw of this.dowelItems()) for (let c = 0; c < dw.count; c++) items.push({ kind: 'dowel', part: -1, pos: dw.pos, idx: dw.idx, w: dw.w, d: dw.d, h: dw.h, name: dw.name });
    const gap = 6;
    const order = items.slice().sort((a, b) => b.d - a.d);
    let plate = 0, x = 0, y = 0, rowH = 0;
    for (const it of order) {
      if (x > 0 && x + it.w > bx) { x = 0; y += rowH + gap; rowH = 0; }
      if (y > 0 && y + it.d > by) { plate++; x = 0; y = 0; rowH = 0; }
      it.plate = plate; it.u = x; it.v = y; x += it.w + gap; rowH = Math.max(rowH, it.d);
      it.fits = it.w <= bx + 1e-6 && it.d <= by + 1e-6 && it.h <= bh + 1e-6;
    }
    // centre what is on each plate
    for (let k = 0; k <= plate; k++) {
      const on = order.filter((it) => it.plate === k);
      const uw = Math.max(...on.map((it) => it.u + it.w)), vd = Math.max(...on.map((it) => it.v + it.d));
      const su = Math.max(0, (bx - uw) / 2), sv = Math.max(0, (by - vd) / 2);
      on.forEach((it) => { it.u += su; it.v += sv; });
    }
    return { items, plates: plate + 1, bx, by, bh };
  }
  /** one oriented dowel per distinct size with its count */
  dowelItems() {
    if (this._dowelKey !== this.result) {
      const groups = new Map();
      for (const d of this.result.dowels) {
        const key = `${fmt(d.radius * 2)}x${fmt(d.length)}`;
        const g = groups.get(key) || { d, count: 0, key }; g.count++; groups.set(key, g);
      }
      this._dowelCache = [...groups.values()].map((g) => {
        const m = makeDowel(this.W, g.d.n, [0, 0, 0], g.d.length, g.d.radius, 0.6);
        const arr = toArrays(m); m.delete?.();
        const pos = orientForPrint(arr.positions, rotationBetween(g.d.n, [1, 0, 0]), true);
        let mx = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < pos.length; k += 3) for (let c = 0; c < 3; c++) if (pos[k + c] > mx[c]) mx[c] = pos[k + c];
        return { key: g.key, name: `duebel_${g.key}mm_${g.count}x.stl`, count: g.count, pos, idx: arr.indices, w: mx[0] * 2, h: mx[1], d: mx[2] * 2 };
      });
      this._dowelKey = this.result;
    }
    return this._dowelCache;
  }
  /** an item's vertices in scene space (Y-up, bed depth along -z) on its plate; shiftX moves plate k aside for the preview */
  placed(it, shiftX = 0) {
    const out = new Float32Array(it.pos.length);
    const cx = it.u + it.w / 2 + shiftX, cz = -(it.v + it.d / 2);
    for (let i = 0; i < out.length; i += 3) { out[i] = it.pos[i] + cx; out[i + 1] = it.pos[i + 1]; out[i + 2] = it.pos[i + 2] + cz; }
    return out;
  }

  // ---- automatic connectors: changes are staged, "Verbinder anwenden" commits, the result is reported and shown in 3D ----
  /** hand-placed inserts follow the insert settings: footprint, depth and side are refreshed and the cut is recomputed */
  refreshInsertConns() {
    const mine = this.conns.filter((q) => q.type === 'insert'); if (!mine.length) return;
    const v = this.insertConnVals(); for (const q of mine) Object.assign(q, v);
    this.refreshConnView(); this.renderConnList(); this.queueConnRecompute();
  }

  markAutoDirty() {
    this.refreshInsertConns();
    if (!this.cuts.length) return;
    this.autoDirty = true; this.renderAutoStatus();
    // small models: recompute by itself shortly after the last change so the preview follows the settings; big ones wait for the button
    const tris = this.geom?.index ? this.geom.index.count / 3 : 0;
    clearTimeout(this._autoT);
    if (this.cuts.some((c) => (c.join || 'auto') === 'auto')) this._autoT = setTimeout(() => { if (this.busy) { this.markAutoDirty(); return; } if (this.cuts.length) this.recompute(); }, tris <= 60000 ? 600 : 1500);
  }

  /** the user picked the hole of the test print that fits */
  pickTestHole(c) {
    const inp = $('splitClr'); if (!inp) return;
    inp.value = String(c); this.saveClr();
    const msg = $('splitFitMsg'); if (msg) msg.textContent = I18n.t('splTestSet', { c: fmtL(c, 2) });
    this.markAutoDirty();
  }

  /** the fit test belongs to the Zinkung (dovetail / finger joint): hand-placed or automatic */
  zinkTestOn() { return $('splitJoint')?.value === 'zink' || $('splitJoint')?.value === 'ecke' || (this.seamMode(this.selSeam()) === 'manual' && $('splitConnType')?.value === 'zink'); }

  /** the clearances of the test (mm): the Zinkung starts at 0.10, a gap of 0.05 is a press fit in FDM */
  fitSteps() { return this.zinkTestOn() ? [0.1, 0.15, 0.2, 0.25, 0.3, 0.35] : [0.05, 0.1, 0.15, 0.2, 0.25, 0.3]; }

  /** the six answer buttons (guide + folded box) follow the test that is offered */
  syncFitChips() {
    const st = this.fitSteps();
    for (const box of [$('splitGuideChips'), document.querySelector('#splitFitBox .split-fit')]) {
      box?.querySelectorAll('button[data-clr]').forEach((b, i) => { if (st[i] == null) return; b.dataset.clr = String(st[i]); b.textContent = `${i + 1} · ${fmtL(st[i], 2)}`; });
    }
    const z = this.zinkTestOn();
    const q = document.querySelector('#splitFitBox .split-fit-q'); if (q) q.textContent = I18n.t(z ? 'splTestPickZ' : 'splTestPick');
  }

  /** test plate for the Zinkung: six grooves (clearance steps), numbered 1..6 at the front, plus ONE matching tail piece (flip it and slide it into each groove) */
  zinkFitTest(Manifold, CrossSection) {
    const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
    const finger = $('splitZinkForm')?.value === 'finger', ang = finger ? 0 : Math.min(20, Math.max(1, num('splitZinkAngle', 9.5)));
    const tn = Math.tan((ang * Math.PI) / 180), D = 6, wb = Math.max(4, Math.min(10, num('splitZinkWidth', 0) || 6)), we = wb + 2 * D * tn;
    const steps = this.fitSteps(), T = D + 2.5, L = 20, front = 8, pitch = we + 2 * 0.35 + 7, Wd = pitch * steps.length, Y = front + L;
    let plate = Manifold.cube([Wd, Y, T], false);
    const cut = (m) => { const r = plate.subtract(m); plate.delete?.(); m.delete?.(); plate = r; };
    const extr = (polys, len) => { const cs = CrossSection.ofPolygons(polys), e = cs.extrude(len), r = e.rotate([90, 0, 0]).translate([0, len, 0]); cs.delete?.(); e.delete?.(); return r; };
    const SEG = { 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgecd' };
    const engrave = (n, cx) => {
      const w = 3.6, h = 5.6, t = 0.9, x0 = cx - w / 2, z0 = (T - h) / 2, dep = 0.6;
      const box = { a: [0, h - t, w, t], d: [0, 0, w, t], g: [0, (h - t) / 2, w, t], f: [0, h / 2 - t / 2, t, h / 2 + t / 2], e: [0, 0, t, h / 2 + t / 2], b: [w - t, h / 2 - t / 2, t, h / 2 + t / 2], c: [w - t, 0, t, h / 2 + t / 2] };
      for (const sg of SEG[n]) { const [bx, bz, bw, bh] = box[sg]; cut(Manifold.cube([bw, dep + 0.1, bh], false).translate([x0 + bx, -0.1, z0 + bz])); }
    };
    steps.forEach((c, k) => {
      const cx = pitch * (k + 0.5);
      const cs = CrossSection.ofPolygons([[[cx - we / 2, T - D], [cx + we / 2, T - D], [cx + wb / 2, T + 0.5], [cx - wb / 2, T + 0.5]]]).offset(c, 'Miter');
      const e = cs.extrude(L + 2), g = e.rotate([90, 0, 0]).translate([0, front + L + 1, 0]); cs.delete?.(); e.delete?.();
      cut(g); engrave(k + 1, cx);
    });
    // the tail piece: base plate, the tail stands on it (narrow at the root, wide at the end); flip it and slide it into a groove
    const bx = Wd + 8, bw = we + 8, tl = L - 2;
    const base = Manifold.cube([bw, tl, 2], false).translate([bx, 0, 0]);
    const rel = Math.max(0, Math.min(0.8, num('splitZinkRelief', 0.25))), ee = Math.min(0.15, rel * 0.3);
    const tail = extr([[[bx + bw / 2 - wb / 2, 1.9], [bx + bw / 2 + wb / 2, 1.9], [bx + bw / 2 + we / 2, 2 + D], [bx + bw / 2 - we / 2, 2 + D]]], tl);
    let piece = base.add(tail); base.delete?.(); tail.delete?.();
    if (rel > 0) { const xl = bx + bw / 2 - wb / 2, xr = bx + bw / 2 + wb / 2, nt = extr([[[xl - ee, 2], [xl + rel, 2], [xl - ee, 2 + rel / 2]], [[xr + ee, 2 + rel / 2], [xr - rel, 2], [xr + ee, 2]]], tl); const p2 = piece.subtract(nt); piece.delete?.(); nt.delete?.(); piece = p2; }
    const r = plate.add(piece); plate.delete?.(); piece.delete?.();
    return r;
  }

  /** small test print: plate with six sockets (clearance 0.05 .. 0.30 mm, marked by 1..6 dots) and two pegs of the current dowel size, built Z-up for the slicer */
  async downloadFitTest() {
    const btn = $('btnSplitFitTest'); const msg = $('splitFitMsg');
    try {
      if (btn) btn.disabled = true;
      if (!this.W) { const { loadManifold } = await import('./csg.js?v=2.0.0'); this.W = await loadManifold(); }
      const { Manifold, CrossSection } = this.W;
      if (this.zinkTestOn()) {
        const zp = this.zinkFitTest(Manifold, CrossSection), zm = zp.getMesh(), znp = zm.numProp, zvp = zm.vertProperties, zn = zvp.length / znp, zpos = new Float32Array(zn * 3);
        for (let i = 0; i < zn; i++) { zpos[i * 3] = zvp[i * znp]; zpos[i * 3 + 1] = zvp[i * znp + 1]; zpos[i * 3 + 2] = zvp[i * znp + 2]; }
        zp.delete?.();
        const zg = new window.THREE.BufferGeometry();
        zg.setAttribute('position', new window.THREE.BufferAttribute(zpos, 3)); zg.setIndex(new window.THREE.BufferAttribute(new Uint32Array(zm.triVerts), 1)); zg.computeVertexNormals();
        MeshExporter.downloadFile(new Blob([MeshExporter.toBinarySTL(zg)], { type: 'model/stl' }), 'meshdoc_passungstest_zinkung.stl');
        if (msg) msg.textContent = I18n.t('splTestMade');
        return;
      }
      const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
      const D = Math.min(20, Math.max(2, num('splitDia', 5))), len = num('splitLen', 16);
      const depth = Math.min(10, Math.max(6, len / 2)), T = depth + 2, steps = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3];
      const pitch = Math.max(17, D + 8.6), Dh = D + 0.6;
      const y0 = 4 + Dh / 2, Y = y0 + Dh / 2 + 4, Wd = pitch * steps.length;
      let plate = Manifold.cube([Wd, Y, T], false);
      const cut = (m) => { const r = plate.subtract(m); plate.delete?.(); m.delete?.(); plate = r; };
      const add = (m) => { const r = plate.add(m); plate.delete?.(); m.delete?.(); plate = r; };
      // digits 1..6 engraved 0.6 mm deep into the front face (y = 0), 7-segment style so no font is needed
      const SEG = { 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgecd' };
      const engrave = (num, cx) => {
        const w = 3.6, h = 5.6, t = 0.9, x0 = cx - w / 2, z0 = (T - h) / 2, dep = 0.6;
        const box = { a: [0, h - t, w, t], d: [0, 0, w, t], g: [0, (h - t) / 2, w, t], f: [0, h / 2 - t / 2, t, h / 2 + t / 2], e: [0, 0, t, h / 2 + t / 2], b: [w - t, h / 2 - t / 2, t, h / 2 + t / 2], c: [w - t, 0, t, h / 2 + t / 2] };
        for (const sg of SEG[num]) { const [bx, bz, bw, bh] = box[sg]; cut(Manifold.cube([bw, dep + 0.1, bh], false).translate([x0 + bx, -0.1, z0 + bz])); }
      };
      steps.forEach((c, k) => {
        const cx = pitch * (k + 0.5), rr = D / 2 + c;
        cut(Manifold.cylinder(depth + 1, rr, rr, 64, false).translate([cx, y0, 2]));
        engrave(k + 1, cx);
      });
      // two pegs like the real fused peg (slightly tapered tip), each on a thin brim so it sticks to the bed
      for (let i = 0; i < 2; i++) {
        const px = Wd + 6 + (D + 8) / 2 + i * (D + 10), py = (D + 8) / 2;
        add(Manifold.cylinder(0.6, (D + 8) / 2, (D + 8) / 2, 48, false).translate([px, py, 0]));
        add(Manifold.cylinder(depth, D / 2, Math.max(0.5, D / 2 - 0.45), 48, false).translate([px, py, 0.6]));
      }
      const mesh = plate.getMesh(); const np = mesh.numProp, vp = mesh.vertProperties, n = vp.length / np;
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { pos[i * 3] = vp[i * np]; pos[i * 3 + 1] = vp[i * np + 1]; pos[i * 3 + 2] = vp[i * np + 2]; }
      plate.delete?.();
      const g = new window.THREE.BufferGeometry();
      g.setAttribute('position', new window.THREE.BufferAttribute(pos, 3));
      g.setIndex(new window.THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
      g.computeVertexNormals();
      MeshExporter.downloadFile(new Blob([MeshExporter.toBinarySTL(g)], { type: 'model/stl' }), `meshdoc_passungstest_D${fmt(D)}.stl`);
      if (msg) msg.textContent = I18n.t('splTestMade');
    } catch (e) {
      console.error('fit test failed', e);
      if (msg) msg.textContent = String(e.message || e);
    } finally { if (btn) btn.disabled = false; }
  }

  saveClr() { try { localStorage.setItem('meshdoc.split.clr', String($('splitClr')?.value)); } catch (_) { /* ignore */ } this.renderGuide(); }

  /** the buttons are named by the problem (data-fit: stuck/tight < 0, loose/wobble > 0): too tight needs MORE clearance, too loose LESS */
  fitFeedback(delta) {
    const inp = $('splitClr'); if (!inp) return;
    const cur = parseFloat(inp.value); const from = Number.isFinite(cur) ? cur : 0.2;
    const msg = $('splitFitMsg');
    if (delta === 0) { this.saveClr(); if (msg) msg.textContent = I18n.t('splFitSaved', { c: fmtL(from, 2) }); return; }
    const to = Math.min(0.6, Math.max(0, Math.round((from - delta) * 100) / 100));
    inp.value = String(to); this.saveClr();
    if (msg) msg.textContent = I18n.t(to === from ? 'splFitLimit' : 'splFitSet', { a: fmtL(from, 2), b: fmtL(to, 2) });
    this.markAutoDirty();
  }

  // ---------------------------------------------------------------------------------------------- heat-set inserts
  /** all insert settings as the cut engine wants them (pocket diameter = datasheet hole + printer compensation, or the value picked in the fit test) */
  insertOpts() {
    const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
    const pre = INSERT_PRESETS[$('splitInsSize')?.value] || INSERT_PRESETS.m3;
    const od = num('splitInsOd', pre.od);
    const insertHeadType = ['csk', 'none'].includes($('splitInsHeadType')?.value) ? $('splitInsHeadType').value : 'cyl';
    return {
      insertOd: od,
      insertD: insertPocketDiameter({ od, under: num('splitInsUnder', 0.5), nozzle: num('splitInsNozzle', 0.4), material: $('splitInsMat')?.value || 'pla', custom: num('splitInsPocket', 0) }),
      insertLen: Math.max(2, num('splitInsLen', pre.len)), insertGap: Math.max(0.4, num('splitInsGap', 1)), insertAir: Math.max(0, num('splitInsAir', 1)), insertCham: Math.max(0, num('splitInsCham', 0.5)),
      insertThread: pre.thread, insertBuild: $('splitInsBuild')?.value === 'stud' ? 'stud' : 'screw', insertSide: $('splitInsSide')?.value || 'auto',
      insertHeadType, insertHead: insertHeadType !== 'none', insertHeadPlay: Math.max(0, num('splitInsHeadPlay', 0.25)), insertHeadSink: Math.max(0, num('splitInsHeadSink', 0.4)),
    };
  }

  /** the insert controls need a loaded model (the option and the fit test stay off until then) */
  syncInsertEnabled() {
    const on = !!this.geom;
    const opt = $('splitJointInsertOpt'); if (opt) opt.disabled = !on;
    $('btnSplitInsTest') && ($('btnSplitInsTest').disabled = !on);
    document.querySelectorAll('#splitInsChips button').forEach((b) => { b.disabled = !on; });
    if (!on && $('splitJoint')?.value === 'insert') { $('splitJoint').value = 'dowel'; this.syncJointUI?.(); }
  }

  /** an insert preset fills length and hole; a changed insert / nozzle / material drops a picked pocket (it belonged to the old values) */
  onInsertPreset() {
    const pre = INSERT_PRESETS[$('splitInsSize')?.value]; if (!pre) return;
    const L = $('splitInsLen'), H = $('splitInsOd'); if (L) L.value = String(pre.len); if (H) H.value = String(pre.od);
    this.clearInsertPick();
  }
  clearInsertPick() { const p = $('splitInsPocket'); if (p && p.value !== '') { p.value = ''; const m = $('splitInsFitMsg'); if (m) m.textContent = I18n.t('splInsPickDrop'); } }

  /** on wide screens the preview floats in the 3D view while the joint tab is open (it stays visible while the long settings list scrolls); narrow screens keep it in the panel */
  syncInsFloat() {
    const f = $('splitInsFloat'), box = $('splitInsPreviewBox'); if (!f) return;
    const on = this.mode === 'split' && !!this._pvOn && $('splitRight')?.dataset.active === 'join';
    f.hidden = !on; if (box) box.hidden = !this._pvOn;
    this.fitInsFloat();
  }

  /** the floating card never grows taller than the 3D view: the drawing gets the room that is left (head and caption need about 110 px) */
  fitInsFloat() {
    const f = $('splitInsFloat'), sv = $('splitInsFloatSvg'); if (!f || !sv || f.hidden) return;
    // visible bottom edge = the lowest edge that is not clipped by an ancestor (in the stacked layout the 3D view is clipped shorter than its own height)
    let bottom = Infinity;
    for (let el = f.parentElement; el && el !== document.body; el = el.parentElement) { const cs = getComputedStyle(el); if (cs.overflowY !== 'visible' || el === f.parentElement) bottom = Math.min(bottom, el.getBoundingClientRect().bottom); }
    const room = bottom - f.getBoundingClientRect().top - 135 - 14;
    sv.style.maxHeight = `${Math.max(70, Math.min(270, room))}px`;
  }

  /** which connector the preview shows: the selected hand-placed one, else the form values (manual seam), else the chosen automatic joint of the seam */
  jointPreviewSpec() {
    const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
    const J = this.result?.joints || [], c = Math.max(0, num('splitClr', 0.2));
    const manual = this.cuts.length && this.seamMode(this.selSeam()) === 'manual';
    if (manual) {
      const q = this.conns.find((x) => x.id === this.connSel) || this.formConn();
      if (q.type === 'insert') return { insert: true };
      if (q.type === 'zink') return { spec: { kind: 'zink', n: 1, tail: q.w, depth: q.h, angle: $('splitZinkForm')?.value === 'finger' ? 0 : num('splitZinkAngle', 9.5), c: Number.isFinite(q.c) && q.c > 0 ? q.c : c, relief: Math.max(0, Math.min(0.8, num('splitZinkRelief', 0.25))) } };
      const kind = q.type === 'snap' ? 'snap' : 'peg';
      return { spec: { kind, w: q.w, h: q.h, t: q.t, c: Number.isFinite(q.c) && q.c > 0 ? q.c : c, fixed: q.fixed || 'low', round: q.type !== 'rect' } };
    }
    let j = $('splitJoint')?.value || 'none';
    if (j === 'auto') j = (J.find((x) => x.kind === 'tongue' || x.kind === 'lap' || x.kind === 'peg') || {}).kind === 'peg' || !J.length ? 'dowel' : J.find((x) => x.kind === 'tongue' || x.kind === 'lap').kind;
    if (j === 'insert') return { insert: true };
    if (j === 'dowel') {
      const dia = num('splitDia', 5), len = num('splitLen', 16), fused = !!$('splitFused')?.checked, side = $('splitPegSide')?.value;
      const dd = len / 2;
      return { spec: { kind: 'peg', w: dia, h: fused ? dd : 2 * (dd + 0.4 - Math.max(0, num('splitPegAir', 0.5))), t: dd + (fused ? Math.max(0, num('splitPegAir', 0.5)) : 0.4), c, fixed: fused ? (side === 'low' ? 'low' : 'high') : 'loose', round: true } };
    }
    if (j === 'zink') {
      const r = [...J].reverse().find((x) => x.kind === 'zink'), ang = $('splitZinkForm')?.value === 'finger' ? 0 : num('splitZinkAngle', 9.5), tn = Math.tan(ang * Math.PI / 180);
      if (r) return { spec: { kind: 'zink', n: r.count, tail: r.tail, depth: r.depth, angle: r.angle, P: r.span / r.count, c, relief: r.relief } };
      const n = Math.max(1, Math.round(num('splitZinkCount', 0)) || 3), P = 18, D = num('splitZinkDepth', 0) || 12;
      return { spec: { kind: 'zink', n, tail: num('splitZinkWidth', 0) || Math.max(2, P * 0.5 - D * tn), depth: D, angle: ang, P, c, relief: Math.max(0, Math.min(0.8, num('splitZinkRelief', 0.25))) }, example: true };
    }
    if (j === 'ecke') {
      const r = [...J].reverse().find((x) => x.kind === 'ecke'), ang = $('splitZinkForm')?.value === 'finger' ? 0 : num('splitZinkAngle', 9.5), rel = Math.max(0, Math.min(0.8, num('splitZinkRelief', 0.25)));
      if (r) return { spec: { kind: 'ecke', n: r.count, tail: r.tail, depth: r.depth, angle: r.angle, pitch: r.pitch, c, relief: r.relief } };
      return { spec: { kind: 'ecke', n: Math.max(1, Math.round(num('splitZinkCount', 0)) || 2), tail: num('splitZinkWidth', 0) || 8, depth: 12, angle: ang, pitch: 16, c, relief: rel }, example: true };
    }
    if (j === 'lap' || j === 'tongue') {
      const r = [...J].reverse().find((x) => x.kind === j);
      const D = r ? r.depth : num(j === 'lap' ? 'splitLapDepth' : 'splitTongueDepth', 3), wIn = num(j === 'lap' ? 'splitLapWidth' : 'splitTongueWidth', 0);
      const T = r ? r.thick : (j === 'lap' ? 2.4 : 4), Wd = r ? r.width : (wIn > 0 ? wIn : j === 'lap' ? T / 2 : T / 3);
      return { spec: { kind: j, T, Wd, D, c }, example: !r };
    }
    return {};
  }

  /** live cross-section of every connector kind except the insert (that one has its own drawing); same card, same look */
  renderJointPreview() {
    const p = this.jointPreviewSpec();
    this._pvOn = !!(p.insert || p.spec);
    if (p.spec) {
      const o = sectionPreview(p.spec, (k, v) => I18n.t(k, v));
      const text = p.example ? `${o.text} ${I18n.t('splSecExample')}` : o.text;
      for (const [sv, cp] of [[$('splitInsPreviewSvg'), $('splitInsPreviewCap')], [$('splitInsFloatSvg'), $('splitInsFloatCap')]]) {
        if (!sv) continue;
        sv.setAttribute('viewBox', `${o.vbX} 0 ${o.vbW} ${o.viewH}`); sv.innerHTML = o.svg; if (cp) cp.textContent = text;
      }
    }
    this.syncFitChips();
    this.syncInsFloat();
  }

  /** live cross-section of the connection (insert pocket, screw, head recess) to scale; pure drawing, no cut is recomputed */
  renderInsertPreview(o) {
    const svg = $('splitInsPreviewSvg'), cap = $('splitInsPreviewCap'); if (!svg) return;
    const stud = o.insertBuild === 'stud', scr = SCREWS[o.insertThread] || SCREWS[3];
    const D = o.insertD, cham = Math.max(0, o.insertCham), depth = insertDepth(o), wall = insertWallFor(o), hr = headRecess(o.insertThread, o);
    // the first matching connector of the current cut gives the real values (which piece holds the insert, length of the screw channel, screw length); without a cut a sample piece is drawn
    const J = this.result?.joints || [];
    const ri = [...J].reverse().find((j) => j.kind === 'insert' && j.thread === o.insertThread && j.build === o.insertBuild && Math.abs(j.radius - D / 2) < 1e-6 && Math.abs(j.length - depth) < 1e-6);
    const rs = ri && !stud ? J.filter((j) => j.kind === 'insertScrew' && j.cut === ri.cut).sort((a, b) => Math.hypot(a.pos[0] - ri.pos[0], a.pos[1] - ri.pos[1], a.pos[2] - ri.pos[2]) - Math.hypot(b.pos[0] - ri.pos[0], b.pos[1] - ri.pos[1], b.pos[2] - ri.pos[2]))[0] : null;
    const up = ri ? ri.side === 'high' : o.insertSide !== 'low';   // the piece with the insert lies above the seam
    const DIM = 3.2;   // room beside the pieces for the dimension brackets
    // the two pieces keep a fixed size per insert size (what the defaults of that size need); only pocket, insert, screw and head move when a value changes. They grow only when a value would not fit.
    const pre = INSERT_PRESETS[$('splitInsSize')?.value] || INSERT_PRESETS.m3, hr0 = headRecess(o.insertThread, { ...o, insertHeadType: 'cyl', insertHeadPlay: 0.25, insertHeadSink: 0.4 });
    const hrc = headRecess(o.insertThread, { ...o, insertHeadType: 'csk', insertHeadPlay: 0.25, insertHeadSink: 0.4 });   // the piece is wide enough for either head type
    const refHalf = Math.max(pre.od / 2 + 0.5, stud ? 0 : Math.max(scr.clear / 2, hr0.r, hrc.r)) + Math.max(1.6, 0.35 * pre.od) + DIM, refH = (stud ? pre.len + 3.5 : Math.max(8, hr0.depth + 4)) + pre.len + 3.5;
    const lowT = Math.max(depth + 2.5, pre.len + 1 + 2.5 + 1.5), upT = stud ? lowT : Math.max(hr.depth + 1, Math.max(8, hr0.depth + 4) + 2);
    const sl = stud ? { L: studLength(o) } : ri ? { L: ri.screw } : screwLength(upT - (hr.type === 'csk' ? hr.sink : hr.depth), o);
    const half = Math.max(Math.max(D / 2 + cham, stud ? 0 : Math.max(scr.clear / 2, hr.r)) + wall, refHalf - DIM);
    const W = 2 * (half + DIM), H = upT + lowT, k = Math.min(250 / (2 * refHalf), 150 / refH, 250 / W, 280 / H), cx = 140, ys = 14 + (up ? lowT : upT) * k, x = (mm) => (cx + mm * k).toFixed(1), y = (mm) => (ys + mm * k).toFixed(1);
    const ty = (mm) => (up ? 2 * ys - (ys + mm * k) : ys + mm * k);   // screen height of a section coordinate: text is not mirrored with the drawing
    const poly = (pts, cls) => `<polygon class="${cls}" points="${pts.map(([a, b]) => `${x(a)},${y(b)}`).join(' ')}"/>`;
    const rect = (x0, y0, x1, y1, cls) => poly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], cls);
    const ln = (x0, y0, x1, y1, cls) => `<line class="${cls}" x1="${x(x0)}" y1="${y(y0)}" x2="${x(x1)}" y2="${y(y1)}"/>`;
    const tx = (mm, ymm, str, anchor, cls = 'sp-t') => `<text class="${cls}" x="${x(mm)}" y="${(ty(ymm) + 3.5).toFixed(1)}" text-anchor="${anchor}">${str}</text>`;
    const rg = D / 2 + cham, r = D / 2, c = scr.clear / 2;
    // the cut face of both pieces is hatched like a technical section
    const piece = (x0, y0, x1, y1, cls) => rect(x0, y0, x1, y1, cls) + rect(x0, y0, x1, y1, 'sp-hat');
    let g = '<defs><pattern id="spHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" class="sp-hl"/></pattern></defs>';
    g += piece(-half, -upT, half, 0, up ? 'sp-low' : 'sp-up') + piece(-half, 0, half, lowT, up ? 'sp-up' : 'sp-low');
    // pocket in the lower piece (mouth chamfered), the insert sits flush with the seam, free room below it
    g += poly([[-rg, 0], [rg, 0], [r, cham], [r, depth], [-r, depth], [-r, cham]], 'sp-cav');
    const il = Math.min(o.insertLen, depth), ir = Math.min(o.insertOd / 2, rg);
    const bo = Math.min(o.insertThread / 2, ir - 0.3);   // a heat-set insert is a tube: open at both ends, the thread runs through it
    const tube = (y0, y1) => { let t = rect(-ir, y0, -bo, y1, 'sp-ins') + rect(bo, y0, ir, y1, 'sp-ins'); for (let i = 1; i < 5; i++) { const yy = y0 + (y1 - y0) * i / 5; t += ln(-ir, yy, -bo, yy, 'sp-kn') + ln(bo, yy, ir, yy, 'sp-kn'); } return t; };
    g += tube(0, il);
    let scrTop = 0, scrBot = 0;
    if (stud) {
      g += poly([[-rg, 0], [rg, 0], [r, -cham], [r, -depth], [-r, -depth], [-r, -cham]], 'sp-cav') + tube(-il, 0);
      const L = sl.L || 0; if (L) { scrTop = -L / 2; scrBot = L / 2; g += rect(-o.insertThread / 2, scrTop, o.insertThread / 2, scrBot, 'sp-scr'); }
    } else {
      // clearance hole and head recess in the upper piece
      g += rect(-c, -upT, c, 0, 'sp-cav');
      let headTop = 0, headBottom = 0;
      if (hr.type === 'cyl') { g += rect(-hr.r, -upT, hr.r, -upT + hr.depth, 'sp-cav'); headBottom = -upT + hr.depth; headTop = headBottom - scr.headH; g += rect(-scr.head / 2, headTop, scr.head / 2, headBottom, 'sp-scr'); }
      else if (hr.type === 'csk') { g += poly([[-hr.r, -upT], [hr.r, -upT], [c, -upT + hr.depth], [-c, -upT + hr.depth]], 'sp-cav'); headTop = -upT + hr.sink; headBottom = headTop + (scr.cskD / 2 - scr.clear / 2 + 0.4); g += poly([[-scr.cskD / 2, headTop], [scr.cskD / 2, headTop], [o.insertThread / 2, headBottom], [-o.insertThread / 2, headBottom]], 'sp-scr'); }
      else { headBottom = -upT; headTop = headBottom - scr.headH * 0.6; g += rect(-scr.head / 2, headTop, scr.head / 2, headBottom, 'sp-scr'); }
      if (sl.L) {
        const tip = Math.max(headBottom + 1, depth - (o.insertAir ?? 1));   // schematic pieces: the tip always stops insertAir (1 mm) above the pocket floor; the label shows the real screw length
        g += rect(-o.insertThread / 2, headBottom, o.insertThread / 2, tip, 'sp-scr');
        for (let yy = headBottom + 0.8; yy < tip - 0.3; yy += 0.5) g += ln(-o.insertThread / 2, yy, o.insertThread / 2, yy + 0.25, 'sp-th');
        scrTop = hr.type === 'csk' ? headTop : headBottom; scrBot = tip;
      }
    }
    g += `<line class="sp-seam" x1="${x(-half - DIM)}" x2="${x(half + DIM)}" y1="${y(0)}" y2="${y(0)}"/>`;
    // dimension brackets: pocket depth on the right, screw length on the left
    const br = (xm, y0, y1) => ln(xm, y0, xm, y1, 'sp-dm') + ln(xm - 0.7, y0, xm + 0.7, y0, 'sp-dm') + ln(xm - 0.7, y1, xm + 0.7, y1, 'sp-dm');
    const xr = half + 1.4, xl = -(half + 1.4);
    const air = sl.L && !stud ? depth - scrBot : 0;   // free room between the screw tip and the pocket floor
    g += br(xr, 0, depth) + (sl.L ? br(xl, scrTop, scrBot) : '') + (air > 0.05 ? br(xl, scrBot, depth) : '');
    if (up) g = `<g transform="translate(0 ${(2 * ys).toFixed(1)}) scale(1 -1)">${g}</g>`;   // insert piece on top: the whole section is mirrored at the seam
    g += tx(xr + 0.8, depth / 2, fmtL(depth, 1), 'start', 'sp-d') + (sl.L ? tx(xl - 0.8, (scrTop + scrBot) / 2, `${sl.L}`, 'end', 'sp-d') : '');
    if (air > 0.05) g += tx(xl - 0.8, scrBot + air / 2, fmtL(air, 1), 'end', 'sp-d');
    const top = 14, bot = 14 + (upT + lowT) * k;
    g += `<text class="sp-t" x="${x(0)}" y="${(bot + (stud ? 14 : 24)).toFixed(1)}" text-anchor="middle">Ø ${fmtL(D, 2)}</text>`;
    if (!stud) g += `<text class="sp-tag" x="${x(-half)}" y="${top - 4}">${I18n.t(up ? 'splInsPvTagIns' : 'splInsPvTagScr')}</text><text class="sp-tag" x="${x(-half)}" y="${(bot + 10).toFixed(1)}">${I18n.t(up ? 'splInsPvTagScr' : 'splInsPvTagIns')}</text>`;
    const head = stud ? '' : hr.type === 'none' ? I18n.t('splInsPvNoHead') : I18n.t(hr.type === 'csk' ? 'splInsPvCsk' : 'splInsPvCyl', { d: fmtL(hr.r * 2, 1), t: fmtL(hr.depth, 1) });
    const text = I18n.t(stud ? 'splInsPvStud' : 'splInsPvScrew', { m: fmtL(o.insertThread), l: sl.L || '–', w: fmtL(wall, 1), head });
    for (const [sv, cp] of [[svg, cap], [$('splitInsFloatSvg'), $('splitInsFloatCap')]]) {
      if (!sv) continue;
      { const vw = Math.min(280, 2 * (half + DIM) * k + 78); sv.setAttribute('viewBox', `${Math.round(140 - vw / 2)} 0 ${Math.round(vw)} ${Math.ceil(14 + (upT + lowT) * k + (stud ? 20 : 30))}`); } sv.innerHTML = g;
      if (cp) cp.textContent = text;
    }
  }

  /** short line under the fields: what will be modelled, in numbers */
  renderInsertInfo() {
    const el = $('splitInsInfo'); if (!el || !($('splitJoint')?.value === 'insert' || (this.seamMode(this.selSeam()) === 'manual' && $('splitConnType')?.value === 'insert'))) return;
    const o = { ...DEFAULT_CONNECTOR, wall: Math.max(1.2, parseFloat($('splitWall')?.value) || 1.2), ...this.insertOpts() };
    const tmp = { pla: '220–240', petg: '230–250', abs: '250–270', nylon: '270–290' }[$('splitInsMat')?.value] || '220–240';
    const screw = o.insertBuild === 'stud' ? I18n.t('splInsStud', { m: fmtL(o.insertThread), l: studLength(o) || '–' }) : I18n.t('splInsScrew', { m: fmtL(o.insertThread), c: fmtL(SCREWS[o.insertThread]?.clear ?? 0) });
    this.renderInsertPreview(o);
    const loose = o.insertOd > 0 && o.insertD > o.insertOd - 0.1;
    el.classList.toggle('is-warn', loose);
    if (loose) { el.textContent = I18n.t('splInsLooseUi', { d: fmtL(o.insertD, 2), od: fmtL(o.insertOd, 2) }); return; }
    el.textContent = I18n.t('splInsInfo', { d: fmtL(o.insertD, 2), t: fmtL(insertDepth(o), 1), l: fmtL(o.insertLen, 1), g: fmtL(o.insertGap, 1), w: fmtL(insertWallFor(o), 1), tmp, screw });
    const labels = this.insertTestHoles(); document.querySelectorAll('#splitInsChips button').forEach((b, k) => { b.textContent = `${k + 1} · ${fmtL(labels[k], 2)}`; });
  }

  /** the six hole diameters of the test plate: datasheet hole + (pocket - 0.3 ... pocket + 0.2), steps of 0.1 */
  insertTestHoles() {
    const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
    const od = num('splitInsOd', 4.6), base = insertPocketDiameter({ od, under: num('splitInsUnder', 0.5), nozzle: num('splitInsNozzle', 0.4), material: $('splitInsMat')?.value || 'pla' });
    const start = Math.max(1, Math.round((base - 0.3) * 10) / 10);
    return [0, 1, 2, 3, 4, 5].map((k) => Math.round((start + k * 0.1) * 100) / 100);
  }

  /** the user picked the hole of the test print that holds the insert best: it becomes the pocket diameter and travels with the project */
  pickInsertHole(k) {
    const d = this.insertTestHoles()[k]; const inp = $('splitInsPocket'); if (!inp || !(d > 0)) return;
    inp.value = String(d);
    const m = $('splitInsFitMsg'); if (m) m.textContent = I18n.t('splInsPickSet', { d: fmtL(d, 2) });
    this.syncJointUI(); this.markAutoDirty();
  }

  /** small test print: plate with six pockets (finished depth, chamfer, free room), diameters as in insertTestHoles(), digits 1..6 engraved in front; holes open upwards */
  async downloadInsertTest() {
    const btn = $('btnSplitInsTest'); const msg = $('splitInsFitMsg');
    try {
      if (btn) btn.disabled = true;
      if (!this.W) { const { loadManifold } = await import('./csg.js?v=2.0.0'); this.W = await loadManifold(); }
      const { Manifold } = this.W;
      const o = { ...DEFAULT_CONNECTOR, ...this.insertOpts() };
      const holes = this.insertTestHoles(), depth = insertDepth(o), T = depth + 1.8, cham = o.insertCham;
      const Dmax = holes[holes.length - 1], pitch = Math.max(13, Dmax + 7), Y = Dmax + 8, Wd = pitch * holes.length, y0 = Y / 2;
      let plate = Manifold.cube([Wd, Y, T], false);
      const cut = (m) => { const r = plate.subtract(m); plate.delete?.(); m.delete?.(); plate = r; };
      const SEG = { 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgecd' };
      const engrave = (num, cx) => {
        const w = 3.6, h = 5.6, t = 0.9, x0 = cx - w / 2, z0 = (T - h) / 2, dep = 0.6;
        const box = { a: [0, h - t, w, t], d: [0, 0, w, t], g: [0, (h - t) / 2, w, t], f: [0, h / 2 - t / 2, t, h / 2 + t / 2], e: [0, 0, t, h / 2 + t / 2], b: [w - t, h / 2 - t / 2, t, h / 2 + t / 2], c: [w - t, 0, t, h / 2 + t / 2] };
        for (const sg of SEG[num]) { const [bx, bz, bw, bh] = box[sg]; cut(Manifold.cube([bw, dep + 0.1, bh], false).translate([x0 + bx, -0.1, z0 + bz])); }
      };
      holes.forEach((d, k) => {
        const cx = pitch * (k + 0.5), rr = d / 2, z1 = T;
        cut(Manifold.cylinder(depth + 1, rr, rr, 64, false).translate([cx, y0, z1 - depth]));
        if (cham > 0) cut(Manifold.cylinder(cham + 0.01, rr, rr + cham + 0.01, 64, false).translate([cx, y0, z1 - cham]));
        engrave(k + 1, cx);
      });
      const mesh = plate.getMesh(); const np = mesh.numProp, vp = mesh.vertProperties, n = vp.length / np;
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { pos[i * 3] = vp[i * np]; pos[i * 3 + 1] = vp[i * np + 1]; pos[i * 3 + 2] = vp[i * np + 2]; }
      plate.delete?.();
      const g = new window.THREE.BufferGeometry();
      g.setAttribute('position', new window.THREE.BufferAttribute(pos, 3));
      g.setIndex(new window.THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
      g.computeVertexNormals();
      MeshExporter.downloadFile(new Blob([MeshExporter.toBinarySTL(g)], { type: 'model/stl' }), `meshdoc_insert_passungstest_M${fmt(o.insertThread)}.stl`);
      if (msg) msg.textContent = I18n.t('splInsTestMade');
    } catch (e) {
      console.error('insert fit test failed', e);
      if (msg) msg.textContent = String(e.message || e);
    } finally { if (btn) btn.disabled = !this.geom; }
  }

  /** show only the settings that belong to the chosen joint: dowel, lap (Falz), tongue and groove, or automatic (all that may be used) */
  syncJointUI() {
    this.placeInsertPanel();
    const j = $('splitJoint')?.value || 'dowel';
    const uses = (kinds) => kinds.includes(j);
    const vis = (el, on) => { const f = el?.closest?.('.split-field, .split-check') || el; if (f) f.hidden = !on; };
    const dowel = uses(['dowel', 'auto']), seam = uses(['lap', 'tongue', 'auto']), any = j !== 'none';
    const ins = j === 'insert' || (this.seamMode(this.selSeam()) === 'manual' && $('splitConnType')?.value === 'insert');
    ['splitDia', 'splitLen', 'splitPegAir'].forEach((id) => vis($(id), dowel)); ['splitCount', 'splitWall', 'splitMinWall'].forEach((id) => vis($(id), dowel || ins));
    vis($('splitFused'), dowel); { const pf = dowel && !!$('splitFused')?.checked; vis($('splitPegSide'), pf); const ph = $('splitPegSideHint'); if (ph) ph.hidden = !pf; } document.querySelectorAll('[data-seam]').forEach((el) => { el.hidden = !(j === el.dataset.seam || (j === 'ecke' && el.dataset.seam === 'zink') || (j === 'auto' && el.dataset.seam !== 'zink')); });
    { const fz = $('splitZinkForm')?.value === 'finger'; const af = $('splitZinkAngle')?.closest('.split-field'); if (af) af.hidden = (j !== 'zink' && j !== 'ecke') || fz; ['splitZinkDepth', 'splitZinkDir'].forEach((id) => { const f = $(id)?.closest('.split-field'); if (f) f.hidden = j === 'ecke'; }); } vis($('splitClr'), any && !ins); vis($('splitSeparate'), any);
    document.querySelectorAll('[data-ins]').forEach((el) => { el.hidden = !ins; });
    { const stud = $('splitInsBuild')?.value === 'stud'; document.querySelectorAll('[data-ins-screw]').forEach((el) => { el.hidden = !ins || stud; }); }
    this.syncInsFloat();
    { const ht = $('splitInsHeadType')?.value; document.querySelectorAll('[data-ins-head]').forEach((el) => { el.hidden = !ins || $('splitInsBuild')?.value === 'stud' || ht === 'none'; }); }
    this.renderInsertInfo(); this.renderJointPreview();
    const hint = document.querySelector('[data-i18n="splDowelHint"]'); if (hint) hint.hidden = !dowel;
    const sh = document.querySelector('[data-i18n="splSeparateHint"]'); if (sh) sh.hidden = !any;
    const info = $('splitJointInfo'); if (info) { const k = { none: 'splJInfoNone', auto: 'splJInfoAuto', dowel: 'splJInfoDowel', lap: 'splJInfoLap', tongue: 'splJInfoTongue', insert: 'splJInfoInsert', zink: 'splJInfoZink', ecke: 'splJInfoEcke' }[j]; info.textContent = k ? I18n.t(k) : ''; }
    const jh = document.querySelector('[data-i18n="splJointHint"]'); if (jh) jh.hidden = j !== 'auto';
  }

  renderAutoStatus() {
    const el = $('splitAutoStatus'), btn = $('btnSplitJoinApply');
    if (btn) { btn.disabled = !this.cuts.length || this.busy; btn.classList.toggle('btn-primary', !!this.autoDirty); btn.classList.toggle('btn-secondary', !this.autoDirty); }
    if (!el) return;
    if (!this.cuts.length || !this.result) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.classList.toggle('is-dirty', !!this.autoDirty);
    if (this.autoDirty) { el.textContent = I18n.t('splAutoDirty'); return; }
    const J = this.result.joints || [];
    const by = {};
    for (const j of J) {
      if (j.kind === 'insertScrew' || j.kind === 'insertPocket') continue;   // parts of an insert connector, counted once with it
      const k = j.kind === 'dowel' || j.kind === 'peg' ? `${j.kind}|${fmt(j.radius * 2)}` : j.kind === 'insert' ? `ins${j.build === 'stud' ? 'B' : 'A'}|${j.thread}|${j.screw}` : j.kind;
      by[k] = (by[k] || 0) + 1;
    }
    const parts = Object.entries(by).map(([k, n]) => { const [kind, d, l] = k.split('|'); return kind.startsWith('ins') ? I18n.t('splK_' + kind, { n, m: fmtL(parseFloat(d)), l: l && l !== '0' ? l : '–' }) : I18n.t('splK_' + kind, { n, d: d == null ? d : fmtL(parseFloat(d)) }); });
    el.textContent = !$('splitDowelOn')?.checked || $('splitJoint')?.value === 'none' ? I18n.t('splAutoOff') : parts.length ? I18n.t('splAutoDone', { list: parts.join(', ') }) : I18n.t('splAutoNone');
  }

  /** hover in the orientation list: the selected part as a transparent ghost in that orientation, standing on the bed */
  previewOrient(mode) {
    const i = this.selected;
    if (!mode || i == null || !this.result?.parts[i]) { this.view.showGhost(null); return; }
    const o = this.orientedPart(i, mode);
    let at;
    if (this.view.bedOn) {
      const L = this.layoutBed(), it = L.items.find((q) => q.kind === 'part' && q.part === i);
      const shift = it.plate * (L.bx + 30);
      at = [it.u + it.w / 2 + shift - L.bx / 2, -(it.v + it.d / 2) + L.by / 2];
    } else {
      const a = this.result.parts[i].arrays.positions;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = 0; k < a.length; k += 3) { if (a[k] < x0) x0 = a[k]; if (a[k] > x1) x1 = a[k]; if (a[k + 2] < z0) z0 = a[k + 2]; if (a[k + 2] > z1) z1 = a[k + 2]; }
      at = [(x0 + x1) / 2, (z0 + z1) / 2];
    }
    this.view.showGhost(o.pos, this.result.parts[i].arrays.indices, 0xf8fafc, at);
  }

  /** after the user picks another bed: zoom out so the whole bed (with its branding) is in view; the reset button in the viewer goes back to the model */
  frameBed() {
    const v = this.view?.viewer, d = this._bedDimsNow; if (!v?.camera || !v.controls || !d || this.mode !== 'split') return;
    const dir = new THREE.Vector3(0.35, 0.85, 1).normalize();   // from the front, slightly right: the name on the front edge reads left to right
    const halfV = Math.tan((v.camera.fov * Math.PI) / 360), halfH = halfV * Math.min(1, v.camera.aspect || 1);
    const dist = (Math.hypot(d.x, d.z) / 2 / Math.min(halfV, halfH)) * 1.08;
    v.controls.target.set(0, 0, 0); v.camera.position.copy(dir.multiplyScalar(dist));
    v.camera.far = Math.max(v.camera.far, dist * 8); v.camera.updateProjectionMatrix();
    if (v.controls.maxDistance < dist * 2) v.controls.maxDistance = dist * 2;
    v.controls.update(); v.requestRender();
  }

  /** the 3D bed follows the chosen print bed (split mode only) and says so in the hint line */
  syncBedDims() {
    const v = this.view?.viewer; if (!v?.setBedDims) return;
    const hint = document.querySelector('[data-i18n="watermarkHint"], [data-i18n="watermarkHintBed"], [data-i18n="watermarkHintBedTouch"]');
    if (this.mode !== 'split') { v.setBedDims(null); if (hint) { hint.dataset.i18n = 'watermarkHint'; hint.textContent = I18n.t('watermarkHint'); } return; }
    const x = parseFloat($('splitBedX')?.value) || 220, z = parseFloat($('splitBedZ')?.value) || 220;
    v.setBedDims({ x, z });
    this._bedDimsNow = { x, z };
    const hk = window.matchMedia?.('(pointer: coarse)').matches ? 'watermarkHintBedTouch' : 'watermarkHintBed';   // a touch screen has no right mouse button
    if (hint) { hint.dataset.i18n = hk; hint.textContent = I18n.t(hk, { w: x, d: z }); }
  }

  /** bed preview only on the Export tab and only while a result exists */
  updateBed() {
    this.syncBedDims();
    const on = !!this.result && $('splitRight')?.dataset.active === 'export' && $('splitBedView')?.checked && this.mode === 'split';
    if (!on) { if (this.view.bedOn) this.view.showBed(null); const bi = $('splitBedInfo'); if (bi) bi.textContent = ''; return; }
    if (this.selected == null && this.result.parts.length) { this.selected = 0; this.view.highlightPart(0); this.renderParts(); this.syncOrientSelect(); }   // the lying options need a part: start with the first
    const L = this.layoutBed();
    const items = L.items.filter((it) => it.kind === 'part' || true).map((it) => {
      const shift = it.plate * (L.bx + 30);
      return { positions: this.placed(it, shift), indices: it.idx, part: it.part, color: it.kind === 'part' ? SPLIT_COLORS[it.part % SPLIT_COLORS.length] : 0xf8fafc, center: [it.u + it.w / 2 + shift, it.h / 2, -(it.v + it.d / 2)] };
    });
    this.view.showBed({ bx: L.bx, by: L.by, bh: L.bh, plates: L.plates, items });
    const bad = L.items.filter((it) => !it.fits).length;
    const bi = $('splitBedInfo');
    if (bi) bi.textContent = (L.plates > 1 ? I18n.t('splBedPlates', { n: L.plates }) : I18n.t('splBedOne')) + (bad ? ' ' + I18n.t('splBedTooBig', { n: bad }) : '');
  }

  // ---------------------------------------------------------------------------------------------- rendering
  setMsg(text, kind = null, withRepair = false) {
    const el = $('splitMsg'); if (!el) return;
    if (!text || (Array.isArray(text) && !text.length)) { el.hidden = true; el.textContent = ''; el.className = 'split-msg'; return; }
    el.hidden = false; el.className = 'split-msg' + (kind ? ' ' + kind : '');
    el.textContent = '';
    (Array.isArray(text) ? text : [text]).forEach((t) => { const p = document.createElement('p'); p.textContent = t; el.appendChild(p); });
    if (withRepair) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-secondary';
      b.textContent = I18n.t('splGoRepair');
      b.addEventListener('click', () => this.applyMode('repair', { push: true }));
      el.appendChild(b);
    }
  }

  /** first-use hint in the 3D view: says what can be grabbed, until the user has moved the plane once */
  updateDragHint() {
    const host = this.app?.viewer?.container; if (!host) return;
    let el = $('splitDragHint');
    if (!el) { el = document.createElement('div'); el.id = 'splitDragHint'; el.className = 'split-drag-hint'; el.setAttribute('role', 'status'); el.hidden = true; host.appendChild(el); }
    let seen = false; try { seen = localStorage.getItem('meshdoc.split.dragSeen') != null; } catch (_) { /* storage blocked */ }
    if (this._touched && !seen) { try { localStorage.setItem('meshdoc.split.dragSeen', '1'); } catch (_) { /* ignore */ } seen = true; }
    const show = this.mode === 'split' && !!this.analysis && !this.result && !this._touched && !seen;
    if (show) el.textContent = I18n.t('splDragHint');
    el.hidden = !show;
  }

  render() {
    this.renderSuggestions(); this.renderCuts(); this.renderParts(); this.renderConns(); this.syncJm(); this.renderSeams();
    this.renderAxis(); this.renderPosition(); this.renderChart();
    const apply = $('btnSplitApply'); if (apply) apply.disabled = !this.analysis;
    { const lg = $('splitLegend'); if (lg) lg.hidden = !(this.analysis && (this.analysis.candidates || []).length && !this.result); }   // explains what the numbered chips are
    for (const id of ['btnSplitApply', 'btnTopApply']) {
      const bt = $(id); if (!bt) continue;
      const k = this.editIdx != null ? 'splEditApply' : (this.planeIdle && this.result) ? 'splG_more_b' : this.cuts.length ? 'splApplyCut2' : 'splApplyCut';
      bt.dataset.i18n = k; bt.textContent = I18n.t(k, { n: (this.editIdx ?? 0) + 1 });
      const second = k === 'splG_more_b';   // asking for a further cut is the side path: the main action is the bottom bar
      bt.classList.toggle('btn-secondary', second); bt.classList.toggle('btn-primary', !second);
    }
    const ce = $('btnSplitCancelEdit'); if (ce) { ce.hidden = true; ce.onclick = () => this.cancelEdit(); }   // cancelling lives in the bottom bar and in the cut card: one more copy up here only adds noise
    const ta = $('btnTopApply'); if (ta) ta.disabled = !this.analysis;
    this.renderTilt(); this.renderOnly(); this.renderGuide();
    this.updateDragHint();
    { const pk = this.parked(), ctl = $('splitPlaneCtl'), ph = $('splitParkedHint'); if (ctl) { ctl.inert = pk; ctl.classList.toggle('is-parked', pk); } if (ph) ph.hidden = !pk; }
    const exp = $('btnSplitExport'); if (exp) exp.disabled = !this.result;
    const sp = $('btnSplitSaveProject'); if (sp) sp.disabled = !this.geom || !!this.busy;
  }

  /** "Höhe" for an axis plane, "schräg 12°" for a tilted one */
  dirLabel(n) {
    let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(n[i]) > Math.abs(n[k])) k = i;
    const ang = Math.acos(Math.min(1, Math.abs(n[k]))) / RAD;
    const name = I18n.t('splDirAxis' + k);   // plain words (width / height / depth), not the slicer letters
    return ang < 0.5 ? name : I18n.t('splDirTilt', { a: Math.round(ang), axis: name });
  }

  renderSuggestions() {
    const ol = $('splitSuggestList'); if (!ol) return;
    ol.textContent = '';
    { const blk = $('splitSuggestBlock'); const A = this.analysis; if (blk) blk.hidden = !!A && !A.detecting && !(A.all?.length) && !A.hollow; }   // nothing found and nothing switched off: the guide card already says what to do
    const list = this.analysis?.candidates || [];
    { const sh = $('splitSuggestHint'); if (sh) sh.hidden = !!this.analysis?.hollow; ol.hidden = !list.length && !!this.analysis?.hollow && !this.analysis?.detecting; }   // hollow model: the orange note and the organic hint already say it
    if (!list.length) {
      const li = document.createElement('li'); li.className = 'is-empty';
      if (!this.analysis) li.textContent = I18n.t('splNeedModel');
      else if (this.analysis.detecting) { li.className = 'split-busy'; li.textContent = I18n.t('splDetecting'); }
      else {
        li.className = 'is-empty'; li.textContent = I18n.t(this.suggestOn === false && this.analysis.all?.length ? 'splSuggestOffShort' : 'splNoSuggestShort');
      }
      ol.appendChild(li); return;
    }
    for (const c of list) {
      const li = document.createElement('li');
      if (c.id === this.activeCand) li.classList.add('is-active');
      const num = document.createElement('span'); num.className = 'sl-num'; num.textContent = c.id;
      num.style.background = SPLIT_COLORS[(c.id - 1) % SPLIT_COLORS.length]; num.style.color = '#0a0d14';
      const main = document.createElement('span'); main.className = 'sl-main';
      const st = document.createElement('strong');
      st.textContent = I18n.t(c.kind === 'plug' ? 'splKindPlug' : c.kind === 'neck' ? 'splKindNeck' : 'splKindStep');
      const sub = document.createElement('span'); sub.className = 'sl-sub';
      sub.textContent = c.kind === 'plug'
        ? I18n.t('splSuggestRowPlug', { h: fmtL(c.height), area: Math.round(c.area), v: fmtL(c.volume / 1000) })
        : I18n.t('splSuggestRow', { kind: '', axis: this.dirLabel(c.n), pos: fmtL(Math.abs(c.d)), area: Math.round(c.area) }).replace(/^\s*·\s*/, '');
      main.append(st, sub);
      const b = document.createElement('button'); b.type = 'button'; b.textContent = I18n.t('splUse');
      b.addEventListener('click', (e) => { e.stopPropagation(); this.useCandidate(c.id); });
      // the whole row reacts: hover highlights the part in the 3D view, click / Enter takes it over
      li.tabIndex = 0; li.setAttribute('role', 'button'); li.classList.add('is-clickable');
      li.addEventListener('mouseenter', () => this.hoverCandidate(c.id));
      li.addEventListener('mouseleave', () => this.hoverCandidate(null));
      li.addEventListener('focus', () => this.hoverCandidate(c.id));
      li.addEventListener('blur', () => this.hoverCandidate(null));
      li.addEventListener('click', () => this.useCandidate(c.id));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.useCandidate(c.id); } });
      li.append(num, main, b); ol.appendChild(li);
    }
  }

  // ---------------------------------------------------------------------------------------------- hand-placed connectors
  static CONN_KINDS = {
    round: { type: 'round', w: 5, l: 0, h: 6, t: 6.4 },
    tongue: { type: 'rect', w: 3, l: 14, h: 5, t: 5.4 },
    block: { type: 'rect', w: 8, l: 8, h: 6, t: 6.4 },
    snap: { type: 'snap', w: 6, l: 0, h: 7, t: 7.4 },
    insert: { type: 'insert', w: 5, l: 0, h: 8, t: 8 },
    zink: { type: 'zink', w: 8, l: 0, h: 6, t: 6 },
  };

  bindConns() {
    $('splitConnType')?.addEventListener('change', () => {
      const k = SplitMode.CONN_KINDS[$('splitConnType').value] || SplitMode.CONN_KINDS.round;
      const sel = this.conns.find((q) => q.id === this.connSel);
      // a new type brings its usual size; the chosen connector keeps its own values except the type
      const set = (id, v) => { const e = $(id); if (e) e.value = v; };
      if (k.type !== 'insert') { set('splitConnW', k.w); set('splitConnL', k.l || k.w); set('splitConnH', k.h); set('splitConnT', k.t); }
      this.syncJointUI();
      if (sel) this.applyFormToSel(); else this.renderConnForm();
    });
    ['splitConnW', 'splitConnL', 'splitConnH', 'splitConnT', 'splitConnRot', 'splitConnFix', 'splitConnC', 'splitConnWall'].forEach((id) => $(id)?.addEventListener('input', () => this.applyFormToSel()));
    $('splitConnCut')?.addEventListener('change', () => { this.syncJm(); this.renderSeams(); this.showSeam(); });
    $('btnConnAdd')?.addEventListener('click', () => this.setConnMode(!this.connMode));
    $('btnConnAll')?.addEventListener('click', () => this.applyFormToSeam());
    $('btnAutoToConn')?.addEventListener('click', () => this.autoToManual(this.selSeam()));
    ['splitClr', 'splitWall'].forEach((id) => $(id)?.addEventListener('change', () => { if (this.connSel == null) { const c1 = $('splitConnC'), w1 = $('splitConnWall'); if (c1) c1.value = $('splitClr')?.value || '0.2'; if (w1) w1.value = $('splitWall')?.value || '1.2'; } }));
    { const c0 = $('splitConnC'), w0 = $('splitConnWall'); if (c0) c0.value = $('splitClr')?.value || '0.2'; if (w0) w0.value = $('splitWall')?.value || '1.2'; }
    const gridChanged = () => {
      const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
      this.grid.on = !!$('splitGridOn')?.checked; this.grid.kind = $('splitGridKind')?.value || 'rect';
      this.grid.size = Math.max(1, Math.min(50, num('splitGridSize', 5))); this.grid.spokes = Math.max(2, Math.min(24, Math.round(num('splitGridSpokes', 8))));
      const o = $('splitGridOpts'); if (o) o.hidden = !this.grid.on;
      const sp = $('splitGridSpokesF'); if (sp) sp.hidden = this.grid.kind !== 'polar';
      this.showSeam(); this.renderSeams(); this.refreshConnView();
    };
    ['splitGridOn', 'splitGridKind', 'splitGridSize', 'splitGridSpokes'].forEach((id) => { $(id)?.addEventListener('input', gridChanged); $(id)?.addEventListener('change', gridChanged); });
    $('btnConnMove')?.addEventListener('click', () => { if (this.connSel == null) return; this.connMoving = !this.connMoving; this.setConnMode(true); this.renderConns(); });
    $('btnConnDel')?.addEventListener('click', () => this.deleteConn(this.connSel));
    $('splitConnList')?.addEventListener('keydown', (e) => { if ((e.key === 'Delete' || e.key === 'Backspace') && this.connSel != null) { e.preventDefault(); this.deleteConn(this.connSel); } });
  }

  formConn() {
    const num = (id, d) => { const v = parseFloat($(id)?.value); return Number.isFinite(v) ? v : d; };
    const kind = $('splitConnType')?.value || 'round';
    const base = SplitMode.CONN_KINDS[kind] || SplitMode.CONN_KINDS.round;
    if (kind === 'insert') {   // a heat-set insert: size, depth, screw and head come from the insert settings; the grid only needs its footprint and depth
      return { kind, ...this.insertConnVals(), wall: Math.max(1.2, num('splitWall', 1.2)) };
    }
    const h = Math.max(1, num('splitConnH', base.h));
    return {
      kind, type: base.type, w: Math.max(1, num('splitConnW', base.w)), l: Math.max(1, num('splitConnL', base.l || base.w)),
      rot: num('splitConnRot', 0), h, t: Math.max(h * 0.5, num('splitConnT', h + 0.4)), fixed: $('splitConnFix')?.value || 'low',
      c: Math.max(0, Math.min(0.6, num('splitConnC', num('splitClr', 0.2)))), wall: Math.max(1.2, num('splitConnWall', num('splitWall', 1.2))),
    };
  }

  applyFormToSel() {
    const sel = this.conns.find((q) => q.id === this.connSel);
    if (sel) { Object.assign(sel, this.formConn()); this.refreshConnView(); this.renderConnList(); this.queueConnRecompute(); }
    this.renderConnForm();
  }

  insertConnVals() {
    const o = { ...DEFAULT_CONNECTOR, ...this.insertOpts() }, d = insertDepth(o), w = o.insertD + 2 * Math.max(0, o.insertCham);
    return { type: 'insert', w, l: w, rot: 0, h: d, t: d, fixed: o.insertBuild === 'stud' ? null : o.insertSide === 'high' ? 'low' : o.insertSide === 'low' ? 'high' : null, c: 0 };
  }

  /** the insert settings live in the automatic block; for hand-placed inserts the same panel moves under the connector form (one set of values for both) */
  placeInsertPanel() {
    const box = document.querySelector('.split-seamgrp[data-ins]'), anchor = $('splitInsAnchor'), slot = $('splitConnInsSlot'); if (!box || !anchor || !slot) return;
    const manualIns = this.seamMode(this.selSeam()) === 'manual' && ($('splitConnType')?.value === 'insert');
    if (manualIns && box.parentNode !== slot) slot.appendChild(box);
    else if (!manualIns && box.parentNode === slot) anchor.after(box);
    slot.hidden = !manualIns;
    box.hidden = !(manualIns || $('splitJoint')?.value === 'insert');
    this.syncInsFloat?.();
  }

  renderConnForm() {
    const kind = $('splitConnType')?.value || 'round';
    const isIns = kind === 'insert';
    ['splitConnW', 'splitConnL', 'splitConnH', 'splitConnT', 'splitConnRot', 'splitConnC', 'splitConnWall', 'splitConnFix'].forEach((id) => { const f = $(id)?.closest('.split-field'); if (f && isIns) f.hidden = true; });
    this.placeInsertPanel();
    const rect = kind === 'tongue' || kind === 'block', zk = kind === 'zink';
    if (!isIns) {
      for (const id of ['splitConnW', 'splitConnH', 'splitConnT', 'splitConnC', 'splitConnWall', 'splitConnFix']) { const f = $(id)?.closest('.split-field'); if (f) f.hidden = false; }
      const lf = $('splitConnL')?.closest('.split-field'); if (lf) lf.hidden = !rect;
      const rf = $('splitConnRot')?.closest('.split-field'); if (rf) rf.hidden = !(rect || kind === 'snap' || zk);
      for (const id of ['splitConnT', 'splitConnWall', 'splitConnFix']) { const f = $(id)?.closest('.split-field'); if (f && zk) f.hidden = true; }
    }
    const wl = $('splitConnW')?.parentElement?.querySelector('span');
    if (wl) wl.textContent = I18n.t(rect || zk ? 'splConnWidth' : 'splConnDia');
    const info = $('splitConnSelInfo');
    if (info) {
      const i = this.conns.findIndex((q) => q.id === this.connSel);
      info.textContent = i >= 0 ? I18n.t('splConnSelOne', { n: i + 1 }) : I18n.t('splConnSelNew');
      info.classList.toggle('is-sel', i >= 0);
    }
    const cw = $('splitConnWall'); if (cw) cw.min = '1.2';
    const ab = $('btnConnAll'); if (ab) ab.disabled = !this.conns.some((q) => q.cut === this.selSeam());
    const cv = $('btnAutoToConn'); if (cv) cv.disabled = !this.convertibleJoints(this.selSeam()).length;
  }

  /** dowels / pegs the automatic mode placed on one seam (lap, tongue and collar joints have no single position) */
  convertibleJoints(i) { return (this.result?.joints || []).filter((j) => j.cut === i && (j.kind === 'dowel' || j.kind === 'peg')); }

  /** turn the automatic dowels of a seam into ordinary connectors, each with its own size, depth, clearance and wall */
  autoToManual(i) {
    const js = this.convertibleJoints(i); if (!js.length) return;
    const c0 = Math.max(0, parseFloat($('splitClr')?.value) || 0.2), w0 = Math.max(1.2, parseFloat($('splitWall')?.value) || 1.2);
    let last = null;
    for (const j of js) {
      const len = j.length, peg = j.kind === 'peg';
      const h = Math.max(1, peg ? len - 0.4 : len / 2), p = j.pos.slice();
      if (peg) { const off = (len - 0.8) / 2; for (let k = 0; k < 3; k++) p[k] += j.n[k] * off; }   // the mark sits half-way down the peg: back to the seam
      const q = { id: ++this.connSeq, cut: i, p, kind: 'round', type: 'round', w: Math.round(2 * j.radius * 10) / 10, l: Math.round(2 * j.radius * 10) / 10, rot: 0, h: Math.round(h * 10) / 10, t: Math.round((h + 0.4) * 10) / 10, fixed: peg ? 'high' : 'loose', c: c0, wall: w0 };
      this.conns.push(q); last = q;
    }
    this.setSeamJoin(i, 'manual', { go: true });
    if (last) this.selectConn(last.id);
    this.setMsg(I18n.t('splAutoToConnDone', { n: js.length }), 'ok');
  }

  /** hand the values of the form to every connector of the selected seam */
  applyFormToSeam() {
    const ci = this.selSeam(), f = this.formConn();
    this.conns.filter((q) => q.cut === ci).forEach((q) => { const keep = { id: q.id, cut: q.cut, p: q.p, rot: q.rot }; Object.assign(q, f, keep, f.type === 'rect' || f.type === 'snap' ? { rot: f.rot } : {}); });
    this.refreshConnView(); this.renderConnList(); this.queueConnRecompute();
  }

  setConnMode(on) {
    this.connMode = !!on && !!this.result;
    if (!this.connMode) this.connMoving = false;
    this.view.setConnPick(this.connMode);
    if (this.connMode) { // the connectors live inside the model: show it assembled, seam and bodies visible through it
      const ex = $('splitExplode'); if (ex) ex.value = 0;
      this.view.setExplode(0);
    }
    this.refreshConnView();
    const b = $('btnConnAdd'); if (b) { b.classList.toggle('active', this.connMode); b.setAttribute('aria-pressed', String(this.connMode)); }
    this.renderConnMsg();
  }

  renderConnMsg() {
    const el = $('splitConnHint'); if (!el) return;
    el.textContent = !this.result ? I18n.t('splConnNeedCut') : this.connMoving ? I18n.t('splConnMoveHint') : this.connMode ? I18n.t('splConnPickHint') : I18n.t('splConnHint');
  }

  /** Verbindung: entweder automatisch (Dübel, Falz, Nut/Feder) oder von Hand gesetzt, nie beides */
  /** the mode of the seam that is selected in the Connect tab (kept for older callers) */
  get joinMode() { const c = this.cuts[this.selSeam()]; return c && c.join === 'manual' ? 'manual' : 'auto'; }

  /** the snap grid belongs to one seam: every cut plane has its own switch, kind and spacing (stored on the cut) */
  gridOf(ci) {
    const c = this.cuts[ci];
    if (!c) return { on: false, kind: 'rect', size: 5, spokes: 8 };
    return c.grid || (c.grid = { on: false, kind: 'rect', size: 5, spokes: 8 });
  }
  get grid() { return this.gridOf(this.selSeam()); }
  set grid(_) { /* the grid lives on the cut */ }
  syncGridUI() {
    const g = this.grid, set = (id, v) => { const e = $(id); if (e && e.value !== String(v)) e.value = v; };
    const on = $('splitGridOn'); if (on) on.checked = !!g.on;
    set('splitGridKind', g.kind); set('splitGridSize', g.size); set('splitGridSpokes', g.spokes);
    const o = $('splitGridOpts'); if (o) o.hidden = !g.on;
    const sp = $('splitGridSpokesF'); if (sp) sp.hidden = g.kind !== 'polar';
    const lb = on?.parentElement?.querySelector('span'); if (lb) lb.textContent = I18n.t('splGridOnN', { n: this.selSeam() + 1 });
  }

  selSeam() { const v = Number($('splitConnCut')?.value); return Number.isFinite(v) && this.cuts[v] ? v : Math.max(0, this.cuts.length - 1); }
  seamMode(i) { return this.cuts[i]?.join || 'auto'; }
  syncJm() { const root = $('splitRight'); if (root) root.dataset.jm = this.cuts.length ? this.seamMode(this.selSeam()) : 'auto'; this.syncGridUI(); this.syncJointUI(); }
  joinCount() {
    if (!this.result) return 0;
    return (this.result.joints || []).filter((j) => j.kind !== 'insertScrew' && j.kind !== 'insertPocket').length + this.conns.filter((q) => this.cuts[q.cut]?.join === 'manual').length;
  }

  /** every seam is joined its own way: automatic dowels, own connectors or none (glue). Decided per cut, right where the cut is made. */
  setSeamJoin(i, m, { go = false } = {}) {
    const c = this.cuts[i]; if (!c || !['auto', 'none', 'manual'].includes(m)) return;
    const sel = $('splitConnCut'); if (sel) sel.value = String(i);
    c.join = m;
    this.syncJm();
    if (m !== 'manual') { this.connSel = null; this.setConnMode(false); }
    if (go) this.setTab('join');
    if (m === 'manual' && this.result && ($('splitRight')?.dataset.active === 'join')) this.setConnMode(true);
    this.renderCuts(); this.renderSeams(); this.renderConnList(); this.refreshConnView(); this.renderGuide();
    if (this.cuts.length) this.queueConnRecompute();
  }

  joinSeg(i) {
    const seg = document.createElement('div'); seg.className = 'sl-joinseg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', I18n.t('splJoinSegAria', { n: i + 1 }));
    const cur = this.seamMode(i);
    for (const [k, key] of [['auto', 'splJoinAuto'], ['none', 'splJoinNone'], ['manual', 'splJoinManual']]) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = I18n.t(key); b.setAttribute('aria-pressed', String(cur === k)); if (cur === k) b.classList.add('on');
      b.addEventListener('click', (ev) => { ev.stopPropagation(); this.setSeamJoin(i, k, { go: k === 'manual' && $('splitRight')?.dataset.active !== 'join' }); });
      seg.appendChild(b);
    }
    return seg;
  }

  /** Connect tab: one row per seam, with its way of joining and what it holds */
  renderSeams() {
    const ul = $('splitSeams'); if (!ul) return;
    ul.textContent = '';
    if (!this.cuts.length) { const li = document.createElement('li'); li.className = 'is-empty'; li.textContent = I18n.t('splSeamsNone'); ul.appendChild(li); return; }
    const sel = this.selSeam();
    this.cuts.forEach((c, i) => {
      const li = document.createElement('li'); if (i === sel) li.classList.add('is-active');
      li.addEventListener('click', () => { const s = $('splitConnCut'); if (s) s.value = String(i); this.syncJm(); this.renderSeams(); this.showSeam(); this.refreshConnView(); });
      const head = document.createElement('div'); head.className = 'ss-head';
      const num = document.createElement('span'); num.className = 'sl-num sl-cut'; num.textContent = I18n.t('splCutPre') + (i + 1);
      const main = document.createElement('span'); main.className = 'sl-main'; main.textContent = c.plug ? this.cutLabel(c) : this.dirLabel(c.n);
      const m = this.seamMode(i);
      const n = m === 'auto' ? (this.result?.joints || []).filter((j) => j.cut === i && j.kind !== 'insertScrew' && j.kind !== 'insertPocket').length : m === 'manual' ? this.conns.filter((q) => q.cut === i).length : 0;
      const sum = document.createElement('span'); sum.className = 'ss-sum' + (m !== 'none' && !n ? ' warn' : '');
      sum.textContent = I18n.t(m === 'none' ? 'splSeamGlue' : n ? 'splSeamN' : 'splSeamZero', { n }) + (m === 'manual' && c.grid?.on ? ' \u00b7 ' + I18n.t('splSeamGrid') : '');
      head.append(num, main, sum);
      li.append(head, this.joinSeg(i));
      if (!c.plug) { const ed = document.createElement('button'); ed.type = 'button'; ed.className = 'sl-edit'; ed.textContent = I18n.t('splSeamEditCut'); ed.addEventListener('click', (ev) => { ev.stopPropagation(); this.editCut(i); }); li.appendChild(ed); }
      ul.appendChild(li);
    });
  }

  // ---- snap grid on the seam (square or round) ---------------------------------------------------------------------
  insideUV(sg, u, v) {
    let inside = false;
    for (let i = 0; i < sg.length; i += 4) { const ay = sg[i + 1], by = sg[i + 3]; if ((ay > v) !== (by > v) && u < ((sg[i + 2] - sg[i]) * (v - ay)) / (by - ay) + sg[i]) inside = !inside; }
    return inside;
  }

  distUV(sg, u, v) {
    let best = Infinity;
    for (let i = 0; i < sg.length; i += 4) {
      const ax = sg[i], ay = sg[i + 1], dx = sg[i + 2] - ax, dy = sg[i + 3] - ay, l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / l2));
      const d = Math.hypot(u - ax - t * dx, v - ay - t * dy); if (d < best) best = d;
    }
    return best;
  }

  /** how far material continues from world point p along dir (mm), measured on the analysis voxels, capped at maxD */
  matDepth(p, dir, maxD) {
    const v = this.analysis?.vox; if (!v) return maxD;
    const step = v.vs * 0.5;
    for (let t = step; t <= maxD; t += step) {
      const x = Math.floor((p[0] + dir[0] * t - v.origin[0]) / v.vs), y = Math.floor((p[1] + dir[1] * t - v.origin[1]) / v.vs), z = Math.floor((p[2] + dir[2] * t - v.origin[2]) / v.vs);
      if (x < 0 || y < 0 || z < 0 || x >= v.nx || y >= v.ny || z >= v.nz || !v.solid[(z * v.ny + y) * v.nx + x]) return t - step;
    }
    return maxD;
  }

  /** grid of one cut: nodes (only where a connector fits into the material) and the lines, clipped to the section. All in the plane's (u, v) */
  gridData(ci) {
    const sm = this.seamOf(ci); if (!sm || !sm.segs.length) return null;
    const g = this.grid, f = this.formConn();
    const key = `${ci}|${g.kind}|${g.size}|${g.spokes}|${f.w}|${f.h}|${f.t}|${f.fixed}`;
    if (sm._grid && sm._grid.key === key) return sm._grid;
    const sg = sm.segs;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < sg.length; i += 2) { const u = sg[i], v = sg[i + 1]; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, s = g.size, margin = Math.max(f.w / 2 + 2.4, 3);
    const nodes = [], lines = [], bad = [];
    // the pocket needs material behind the face: on a ball or a cone the wall falls away towards the rim, so those points are not offered
    const needUp = f.fixed === 'high' ? 1 : f.t + 1, needDown = f.fixed === 'low' ? 1 : f.t + 1;
    const wp = (u, v) => [0, 1, 2].map((k) => u * sm.B.u[k] + v * sm.B.v[k] + sm.d * sm.n[k]);
    const addNode = (u, v) => {
      if (nodes.length + bad.length >= 6000 || !this.insideUV(sg, u, v) || this.distUV(sg, u, v) < margin) return;
      const P = wp(u, v);
      const okDepth = this.matDepth(P, sm.n, needUp) >= needUp - 0.01 && this.matDepth(P, sm.n.map((x) => -x), needDown) >= needDown - 0.01;
      (okDepth ? nodes : bad).push([u, v]);
    };
    const run = (ax, ay, bx, by) => { // clipped line: keep the parts inside the section
      const L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L / 0.5)); let start = null;
      for (let k = 0; k <= n; k++) {
        const t = k / n, x = ax + (bx - ax) * t, y = ay + (by - ay) * t, ins = this.insideUV(sg, x, y);
        if (ins && !start) start = [x, y];
        if ((!ins || k === n) && start) { const e = ins ? [x, y] : [ax + (bx - ax) * ((k - 1) / n), ay + (by - ay) * ((k - 1) / n)]; if (Math.hypot(e[0] - start[0], e[1] - start[1]) > 0.2 && lines.length < 40000) lines.push(start[0], start[1], e[0], e[1]); start = null; }
      }
    };
    const R = Math.hypot(u1 - u0, v1 - v0) / 2 + s;
    if (g.kind === 'polar') {
      const rings = Math.min(60, Math.ceil(R / s)), N = g.spokes;
      addNode(cu, cv);
      for (let r = 1; r <= rings; r++) {
        const rr = r * s, segN = Math.max(24, Math.ceil((2 * Math.PI * rr) / 1.5));
        for (let k = 0; k < segN; k++) run(cu + rr * Math.cos((k / segN) * 2 * Math.PI), cv + rr * Math.sin((k / segN) * 2 * Math.PI), cu + rr * Math.cos(((k + 1) / segN) * 2 * Math.PI), cv + rr * Math.sin(((k + 1) / segN) * 2 * Math.PI));
        for (let j = 0; j < N; j++) addNode(cu + rr * Math.cos((j / N) * 2 * Math.PI), cv + rr * Math.sin((j / N) * 2 * Math.PI));
      }
      for (let j = 0; j < N; j++) run(cu, cv, cu + R * Math.cos((j / N) * 2 * Math.PI), cv + R * Math.sin((j / N) * 2 * Math.PI));
    } else {
      const ni = Math.min(80, Math.ceil((u1 - u0) / 2 / s) + 1), nj = Math.min(80, Math.ceil((v1 - v0) / 2 / s) + 1);
      for (let i = -ni; i <= ni; i++) run(cu + i * s, v0 - 1, cu + i * s, v1 + 1);
      for (let j = -nj; j <= nj; j++) run(u0 - 1, cv + j * s, u1 + 1, cv + j * s);
      for (let i = -ni; i <= ni; i++) for (let j = -nj; j <= nj; j++) addNode(cu + i * s, cv + j * s);
    }
    sm._grid = { key, nodes, lines, bad };
    return sm._grid;
  }

  gridNode(ci, u, v) {
    const gd = this.gridData(ci); if (!gd || !gd.nodes.length) return null;
    let best = null, bd = Infinity;
    for (const n of gd.nodes) { const d = (n[0] - u) ** 2 + (n[1] - v) ** 2; if (d < bd) { bd = d; best = n; } }
    return best;
  }

  showGrid() {
    const ci = Number($('splitConnCut')?.value);
    const sm = this.grid?.on && this.connMode && Number.isFinite(ci) ? this.seamOf(ci) : null;
    const gd = sm ? this.gridData(ci) : null;
    if (!gd) { this.view.setGrid(null, null); return; }
    const w = (u, v) => [0, 1, 2].map((k) => u * sm.B.u[k] + v * sm.B.v[k] + sm.d * sm.n[k]);
    const lp = new Float32Array((gd.lines.length / 2) * 3); let o = 0;
    for (let i = 0; i < gd.lines.length; i += 2) { const p = w(gd.lines[i], gd.lines[i + 1]); lp[o++] = p[0]; lp[o++] = p[1]; lp[o++] = p[2]; }
    const np = new Float32Array(gd.nodes.length * 3); o = 0;
    for (const n of gd.nodes) { const p = w(n[0], n[1]); np[o++] = p[0]; np[o++] = p[1]; np[o++] = p[2]; }
    this.view.setGrid(lp, np);
  }

  /** seam of one cut: the model's section on that plane (for a bounded cut only inside its footprint), as 2D segments + the plane frame */
  seamOf(ci) {
    if (this._seam.has(ci)) return this._seam.get(ci);
    const cut = this.cuts[ci]; if (!cut) return null;
    const pl = planeOf(cut), B = pl.basis;
    const { pos, idx } = this.getArrays();
    const out = sectionOutline(pos, idx, pl.n, pl.d, B);
    let segs = out.segs;
    if (cut.plug) {
      const keep = [];
      const hull = cut.plug.hull, U = cut.plug.u, V = cut.plug.v;
      const inHull = (a, b) => { let c = false; for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) { const [xi, yi] = hull[i], [xj, yj] = hull[j]; if ((yi > b) !== (yj > b) && a < ((xj - xi) * (b - yi)) / (yj - yi) + xi) c = !c; } return c; };
      for (let i = 0; i < segs.length; i += 4) {
        const mu = (segs[i] + segs[i + 2]) / 2, mv = (segs[i + 1] + segs[i + 3]) / 2;
        const w = [0, 1, 2].map((k) => mu * B.u[k] + mv * B.v[k] + pl.d * pl.n[k]);
        if (inHull(dot3(U, w), dot3(V, w))) keep.push(segs[i], segs[i + 1], segs[i + 2], segs[i + 3]);
      }
      segs = Float32Array.from(keep);
    }
    const r = { segs, B, n: pl.n, d: pl.d };
    this._seam.set(ci, r);
    return r;
  }

  showSeam() {
    const ci = Number($('splitConnCut')?.value);
    const sm = this.connMode && Number.isFinite(ci) ? this.seamOf(ci) : null;
    this.showGrid();
    if (!sm || !sm.segs.length) { this.view.setSeamLines(null); return; }
    const pts = new Float32Array((sm.segs.length / 4) * 6);
    for (let i = 0, o = 0; i < sm.segs.length; i += 4) {
      for (const [a, b] of [[sm.segs[i], sm.segs[i + 1]], [sm.segs[i + 2], sm.segs[i + 3]]]) {
        for (let k = 0; k < 3; k++) pts[o++] = a * sm.B.u[k] + b * sm.B.v[k] + sm.d * sm.n[k];
      }
    }
    this.view.setSeamLines(pts);
  }

  connItems() {
    const c = parseFloat($('splitClr')?.value); const clr = Number.isFinite(c) ? c : 0.2;
    return this.conns.map((q) => {
      const cut = this.cuts[q.cut]; if (!cut || cut.join !== 'manual') return null;
      const B = planeOf(cut).basis;
      if (q.type === 'insert') {   // the built insert is already drawn from the real result; only the selected one gets an outline, on the side the engine really chose
        if (q.id !== this.connSel) return null;
        const j = (this.result?.joints || []).find((x) => x.kind === 'insert' && x.cut === q.cut && Math.hypot(dot3(B.u, x.pos) - dot3(B.u, q.p), dot3(B.v, x.pos) - dot3(B.v, q.p)) < 1);
        return { id: q.id, p: q.p, n: B.n, u: B.u, v: B.v, type: 'round', w: q.w, l: q.w, rot: 0, h: q.h, t: q.h, fixed: j ? (j.side === 'high' ? 'low' : 'high') : q.fixed, c: 0, outline: true };
      }
      return { id: q.id, p: q.p, n: B.n, u: B.u, v: B.v, type: q.type, w: q.w, l: q.l, rot: q.rot, h: q.fit ? q.fit.h : q.h, t: q.fit ? q.fit.t : q.t, fixed: q.fixed, c: Number.isFinite(q.c) ? q.c : clr };
    }).filter(Boolean);
  }

  refreshConnView() {
    this.view.setConnGhosts(this.result ? this.connItems() : [], this.connSel);
    this.showSeam();
    this.renderConnMap();
  }

  // ---- 2D map of the seam: top view of the cut face with grid and connectors, clickable ---------------------------------------
  renderConnMap() {
    const svg = $('splitConnMap'); if (!svg) return;
    svg.textContent = '';
    const ci = Number($('splitConnCut')?.value);
    const sm = this.result && Number.isFinite(ci) ? this.seamOf(ci) : null;
    if (!sm || !sm.segs.length) return;
    const NS = 'http://www.w3.org/2000/svg', W = 300, H = 220, M = 12, sg = sm.segs;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < sg.length; i += 2) { const u = sg[i], v = sg[i + 1]; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const sc = Math.min((W - 2 * M) / (u1 - u0 || 1), (H - 2 * M) / (v1 - v0 || 1)), ox = (W - (u1 - u0) * sc) / 2, oy = (H - (v1 - v0) * sc) / 2;
    const X = (u) => ox + (u - u0) * sc, Y = (v) => H - (oy + (v - v0) * sc); // v up
    const el = (tag, a, parent = svg) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); parent.appendChild(e); return e; };
    const path = (arr, cls) => { let d = ''; for (let i = 0; i < arr.length; i += 4) d += `M${X(arr[i]).toFixed(1)} ${Y(arr[i + 1]).toFixed(1)}L${X(arr[i + 2]).toFixed(1)} ${Y(arr[i + 3]).toFixed(1)}`; el('path', { d, class: cls }); };
    if (this.grid?.on) { const gd = this.gridData(ci); if (gd) { path(gd.lines, 'cm-grid'); for (const n of gd.nodes) el('circle', { cx: X(n[0]).toFixed(1), cy: Y(n[1]).toFixed(1), r: 1.6, class: 'cm-node' }); for (const n of gd.bad || []) el('circle', { cx: X(n[0]).toFixed(1), cy: Y(n[1]).toFixed(1), r: 1.2, class: 'cm-bad' }); } }
    path(sg, 'cm-seam');
    const B = sm.B;
    for (const q of this.conns) {
      if (q.cut !== ci) continue;
      const u = dot3(B.u, q.p), v = dot3(B.v, q.p), sel = q.id === this.connSel;
      const g = el('g', { class: 'cm-conn' + (sel ? ' is-sel' : ''), 'data-id': q.id });
      if (q.type === 'rect') el('rect', { x: (X(u) - (q.w * sc) / 2).toFixed(1), y: (Y(v) - ((q.l || q.w) * sc) / 2).toFixed(1), width: (q.w * sc).toFixed(1), height: ((q.l || q.w) * sc).toFixed(1), transform: `rotate(${-(q.rot || 0)} ${X(u).toFixed(1)} ${Y(v).toFixed(1)})` }, g);
      else el('circle', { cx: X(u).toFixed(1), cy: Y(v).toFixed(1), r: Math.max(2.5, (q.w / 2) * sc).toFixed(1) }, g);
      const t = el('text', { x: X(u).toFixed(1), y: (Y(v) + 3).toFixed(1), 'text-anchor': 'middle', class: 'cm-num' }, g); t.textContent = String(this.conns.indexOf(q) + 1);
    }
    svg.onclick = (e) => {
      if (!this.result) return;
      const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W, py = ((e.clientY - r.top) / r.height) * H;
      const gEl = e.target.closest?.('.cm-conn');
      if (gEl && !this.connMoving) { this.selectConn(Number(gEl.dataset.id)); return; }
      if (!this.connMode) this.setConnMode(true);
      this.onConnPick({ uv: [u0 + (px - ox) / sc, v0 + (H - py - oy) / sc] });
    };
  }

  /** where a click on the seam lands: on the cut plane, pulled into the material and centred in thin walls */
  seamPoint(ci, ev) {
    const sm = this.seamOf(ci); if (!sm) return null;
    const { n, d, B } = sm;
    let pt = null;
    if (ev.hit && !ev.uv) {
      const dn = dot3(n, ev.hit.point) - d;
      if (Math.abs(dn) < 0.8 && Math.abs(dot3(ev.hit.normal, n)) > 0.9) pt = ev.hit.point.map((x, k) => x - n[k] * dn);
    }
    if (!pt && !ev.uv) {
      const den = dot3(n, ev.ray.d);
      if (Math.abs(den) > 1e-6 && (this.view.explode || 0) <= 0.02) { const t = (d - dot3(n, ev.ray.o)) / den; if (t > 0) pt = ev.ray.o.map((x, k) => x + ev.ray.d[k] * t); }
    }
    if (!pt && !ev.uv) return null;
    let u = ev.uv ? ev.uv[0] : dot3(B.u, pt), v = ev.uv ? ev.uv[1] : dot3(B.v, pt);
    const sg = sm.segs; if (!sg.length) return null;
    if (this.grid?.on) { // snap to the grid node nearest to the click
      const gn = this.gridNode(ci, u, v);
      if (!gn) { this.setMsg(I18n.t((this.gridData(ci)?.bad?.length || 0) ? 'splGridNoDepth' : 'splGridNone'), 'warn'); return null; }
      return { p: [0, 1, 2].map((k) => gn[0] * B.u[k] + gn[1] * B.v[k] + d * n[k]), rot: null };
    }
    // nearest boundary point, inside test, local wall thickness
    let best = Infinity, bq = null, bn = null, bi = -1;
    for (let i = 0; i < sg.length; i += 4) {
      const ax = sg[i], ay = sg[i + 1], bx = sg[i + 2], by = sg[i + 3], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / l2)), qx = ax + t * dx, qy = ay + t * dy, dd = Math.hypot(u - qx, v - qy);
      if (dd < best) { best = dd; bq = [qx, qy]; const l = Math.sqrt(l2); bn = [-dy / l, dx / l]; bi = i; }
    }
    let inside = false;
    for (let i = 0; i < sg.length; i += 4) { const ay = sg[i + 1], by = sg[i + 3]; if ((ay > v) !== (by > v) && u < ((sg[i + 2] - sg[i]) * (v - ay)) / (by - ay) + sg[i]) inside = !inside; }
    let thick = Infinity;
    for (let i = 0; i < sg.length; i += 4) {
      if (i === bi) continue;
      const ax = sg[i], ay = sg[i + 1], ex = sg[i + 2] - ax, ey = sg[i + 3] - ay, den = bn[0] * ey - bn[1] * ex;
      if (Math.abs(den) < 1e-9) continue;
      const tt = ((ax - bq[0]) * ey - (ay - bq[1]) * ex) / den, ss = ((ax - bq[0]) * bn[1] - (ay - bq[1]) * bn[0]) / den;
      if (tt > 0.02 && ss >= 0 && ss <= 1 && tt < thick) thick = tt;
    }
    const f = this.formConn(); const need = Math.min(f.w / 2 + f.wall + f.c, thick / 2);   // radius + minimum wall + clearance
    let rot = null;
    if (!inside || best < need || thick <= 6) {
      const dist = thick <= 6 ? thick / 2 : Math.max(need, 0.5);
      u = bq[0] + bn[0] * dist; v = bq[1] + bn[1] * dist;
      // strips run along the wall: the long side of the strip follows the wall direction
      let a = Math.atan2(bn[0], -bn[1]) / RAD - 90; // tangent = (-bn[1], bn[0])
      while (a > 90) a -= 180; while (a <= -90) a += 180;
      rot = Math.round(a);
    }
    return { p: [0, 1, 2].map((k) => u * B.u[k] + v * B.v[k] + d * n[k]), rot };
  }

  onConnPick(ev) {
    if (!this.connMode || !this.result) return;
    if (ev.ghostId != null && !this.connMoving) { this.selectConn(ev.ghostId); return; }
    const ci = Number($('splitConnCut')?.value);
    if (!Number.isFinite(ci) || !this.cuts[ci]) return;
    const hit = this.seamPoint(ci, ev);
    if (!hit) { if (!this.grid?.on) this.setMsg(I18n.t('splConnMiss'), 'warn'); return; }
    const alignable = (q) => q.type === 'rect' || q.type === 'snap';
    if (this.connMoving) {
      const sel = this.conns.find((q) => q.id === this.connSel);
      if (sel) { sel.p = hit.p; sel.cut = ci; if (hit.rot != null && alignable(sel)) sel.rot = hit.rot; }
      this.connMoving = false;
      if (sel) this.selectConn(sel.id);
    } else {
      const f = this.formConn();
      const q = { id: ++this.connSeq, cut: ci, p: hit.p, ...f };
      if (hit.rot != null && alignable(q)) q.rot = hit.rot;
      this.conns.push(q);
      this.connSel = null; // the form now describes the NEXT connector; click one in the list or in the model to edit it
    }
    this.renderConnMsg(); this.refreshConnView(); this.renderConnList(); this.queueConnRecompute();
  }

  /** drag a connector in the 3D view along the seam (snaps to the grid when it is on); the cut is recomputed on release */
  onConnDrag(ev) {
    if (!this.connMode || !this.result) return;
    if (ev.phase === 'start') { this.selectConn(ev.ghostId); this._dragId = ev.ghostId; return; }
    const q = this.conns.find((c) => c.id === this._dragId);
    if (!q) return;
    if (ev.phase === 'move') {
      const hit = this.seamPoint(q.cut, ev);
      if (hit) { q.p = hit.p; if (hit.rot != null && (q.type === 'rect' || q.type === 'snap')) q.rot = hit.rot; this.refreshConnView(); }
    } else if (ev.phase === 'end') {
      this._dragId = null;
      if (ev.moved) { this.renderConnList(); this.queueConnRecompute(); }
    }
  }

  selectConn(id) {
    this.connSel = id;
    const q = this.conns.find((c) => c.id === id);
    if (q) {
      const set = (el, v) => { const e = $(el); if (e) e.value = v; };
      set('splitConnType', q.kind); set('splitConnW', q.w); set('splitConnL', q.l); set('splitConnH', q.h); set('splitConnT', q.t); set('splitConnRot', q.rot); set('splitConnFix', q.fixed); set('splitConnCut', q.cut); set('splitConnC', Number.isFinite(q.c) ? q.c : ($('splitClr')?.value || 0.2)); set('splitConnWall', Number.isFinite(q.wall) ? q.wall : ($('splitWall')?.value || 1.2));
    }
    this.syncConnButtons(); this.renderConnMsg();
    this.renderConnForm(); this.refreshConnView(); this.renderConnList();
  }

  deleteConn(id) {
    if (id == null) return;
    this.conns = this.conns.filter((q) => q.id !== id);
    this.connSel = null; this.connMoving = false;
    this.refreshConnView(); this.renderConns(); this.queueConnRecompute();
  }

  /** every change re-runs the cut once the hand is off the controls (the cut takes a few seconds on big models) */
  queueConnRecompute() {
    clearTimeout(this._connTimer);
    this._connTimer = setTimeout(async () => {
      if (this.busy) { this.queueConnRecompute(); return; }
      if (this.cuts.length) await this.recompute();
    }, 650);
  }

  /** "Verschieben" and "Löschen" only work on a selected connector: keep them in step with the selection */
  syncConnButtons() {
    const del = $('btnConnDel'); if (del) del.disabled = this.connSel == null;
    const mv = $('btnConnMove'); if (mv) { mv.disabled = this.connSel == null; mv.classList.toggle('active', !!this.connMoving); mv.setAttribute('aria-pressed', String(!!this.connMoving)); }
  }

  renderConns() {
    const sel = $('splitConnCut');
    if (sel) {
      const keep = sel.value;
      sel.textContent = '';
      this.cuts.forEach((c, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = `${i + 1} · ${this.cutLabel(c)}`; sel.appendChild(o); });
      sel.value = this.cuts.some((_, i) => String(i) === keep) ? keep : String(Math.max(0, this.cuts.length - 1));
    }
    const blk = $('splitConnBlock'); if (blk) blk.classList.toggle('is-off', !this.result);
    this.syncConnButtons();
    this.renderConnForm(); this.renderConnList(); this.renderConnMsg();
    if (!this.result && this.connMode) this.setConnMode(false);
    else this.refreshConnView();
  }

  renderConnList() {
    this.renderJointPreview();
    const ul = $('splitConnList'); if (!ul) return;
    ul.textContent = '';
    if (!this.conns.length) { const li = document.createElement('li'); li.className = 'is-empty'; li.textContent = I18n.t('splConnNone'); ul.appendChild(li); return; }
    const names = { round: 'splConnRound', tongue: 'splConnTongue', block: 'splConnBlock', snap: 'splConnSnap', insert: 'splConnInsert' };
    this.conns.forEach((q, i) => {
      const li = document.createElement('li'); li.tabIndex = 0; if (q.id === this.connSel) li.classList.add('is-sel');
      const num = document.createElement('span'); num.className = 'sl-num'; num.textContent = i + 1;
      const main = document.createElement('span'); main.className = 'sl-main';
      const size = q.type === 'rect' ? `${fmtL(q.w)}×${fmtL(q.l)}` : `Ø${fmtL(q.type === 'insert' ? q.w - 2 * Math.max(0, this.insertOpts().insertCham) : q.w, 1)}`;
      if (q.type === 'insert') main.textContent = `${I18n.t('splConnInsert')} ${size} · ${I18n.t('splConnDepth')} ${fmtL(q.t)}`;
      else main.textContent = `${I18n.t(names[q.kind] || 'splConnRound')} ${size} · ${I18n.t('splConnHeight')} ${fmtL(q.h)} / ${I18n.t('splConnDepth')} ${fmtL(q.t)} · ${I18n.t('splConnClrShort')} ${fmtL(Number.isFinite(q.c) ? q.c : 0.2, 2)} / ${I18n.t('splConnWallShort')} ${fmtL(Number.isFinite(q.wall) ? q.wall : 1.2, 1)} · ${I18n.t('splCutN', { n: q.cut + 1 })}`;
      li.append(num, main);
      li.addEventListener('click', () => this.selectConn(q.id));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.selectConn(q.id); } });
      ul.appendChild(li);
    });
  }

  cutLabel(c) {
    if (c.plug) {
      const m = c.meta?.centroid;
      return I18n.t('splCutRowPlug', { h: fmtL(c.plug.height), pos: m ? `${fmtL(m[0], 0)} / ${fmtL(m[1], 0)} / ${fmtL(m[2], 0)}` : '' });
    }
    return I18n.t('splCutRow', { axis: this.dirLabel(c.n), pos: fmtL(c.d, 2) });
  }

  renderCuts() {
    const ul = $('splitCutList'); if (!ul) return;
    const ctl = $('splitPlaneCtl'), slot = $('splitPlaneCtlSlot');
    if (ctl && slot && ctl.parentNode !== slot.parentNode) { slot.parentNode.insertBefore(ctl, slot.nextSibling); ctl.classList.remove('in-card'); }   // back home before the list is rebuilt
    ul.textContent = '';
    if (!this.cuts.length) {
      const li = document.createElement('li'); li.className = 'is-empty'; li.textContent = I18n.t('splNoCuts'); ul.appendChild(li);
    }
    if (this.cutSel != null && this.cutSel >= this.cuts.length) this.cutSel = null;
    this.cuts.forEach((c, i) => {
      const li = document.createElement('li'); li.className = 'cut-card'; if (i === this.cutSel) li.classList.add('is-active');
      li.addEventListener('click', (ev) => { if (ev.target.closest('input,button')) return; this.selectCut(this.cutSel === i ? null : i); });
      // head: number badge, what is cut, what it did
      const head = document.createElement('div'); head.className = 'cc-head';
      const num = document.createElement('span'); num.className = 'sl-num sl-cut'; num.textContent = I18n.t('splCutPre') + (i + 1);
      const main = document.createElement('span'); main.className = 'cc-title';
      const st = document.createElement('strong'); st.textContent = (c.plug ? this.cutLabel(c) : this.dirLabel(c.n)) + (c.target ? ` · ${I18n.t('splCutOnly', { n: c.meta?.part ?? '' })}` : '');
      main.appendChild(st);
      const eff = this.result?.effects?.[i];
      if (eff != null) { const h = document.createElement('span'); h.className = 'sl-hit cc-sub' + (eff === 0 ? ' sl-bad' : ''); h.textContent = I18n.t(eff === 0 ? 'splHit0' : eff === 1 ? 'splHit1' : 'splHitN', { n: eff }); main.appendChild(h); }
      head.append(num, main); li.appendChild(head);
      // position: type it, or drag the number in the 3D view
      if (!c.plug && !(i === this.editIdx && ctl && slot)) {   // while editing, the plane controls (with their own position) sit in this card
        const pos = document.createElement('label'); pos.className = 'cc-pos';
        const pl = document.createElement('span'); pl.textContent = I18n.t('splCutPosL');
        const inp = document.createElement('input'); inp.type = 'number'; inp.step = '0.5'; inp.className = 'sl-pos'; inp.dataset.cut = i;
        inp.value = fmt(c.d, 1); inp.setAttribute('aria-label', I18n.t('splCutPos'));
        const editing = i === this.editIdx;
        if (editing) inp.addEventListener('change', () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) this.setOffset(v); });   // while editing, the number moves the open plane
        else { inp.readOnly = true; inp.tabIndex = -1; inp.title = I18n.t('splEditFirst'); }   // otherwise it is just a read-out: moving starts with "Bearbeiten"
        inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') inp.blur(); });
        const mm = document.createElement('span'); mm.className = 'sl-unit'; mm.textContent = 'mm';
        pos.append(pl, inp, mm);
        if (editing && c.d0 != null && Math.abs(c.d - c.d0) > 0.05) {
          const r = document.createElement('button'); r.type = 'button'; r.className = 'sl-rst'; r.textContent = '\u21ba';
          r.title = I18n.t('splRstCut', { v: fmtL(c.d0, 1) }); r.setAttribute('aria-label', r.title);
          r.addEventListener('click', (ev) => { ev.preventDefault(); this.setOffset(c.d0); });
          pos.appendChild(r);
        }
        li.appendChild(pos);
      }
      // the actions are named and always visible; while a cut is being edited the card itself carries "apply" (not only the round button in the 3D view)
      const act = document.createElement('div'); act.className = 'cc-act';
      if (i === this.editIdx && !c.plug) {
        li.classList.add('is-editing');
        const hint = document.createElement('p'); hint.className = 'cc-edithint'; hint.textContent = I18n.t('splEditCardHint'); li.appendChild(hint);
        if (ctl && slot) { ctl.classList.add('in-card'); li.appendChild(ctl); }   // axis, tilt and position right above "apply": no scrolling between them
        const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'cc-apply'; ok.textContent = I18n.t('splEditApplyCard');
        ok.addEventListener('click', () => { const ap = $('btnSplitApply'); if (ap && !ap.disabled) ap.click(); });
        const no = document.createElement('button'); no.type = 'button'; no.className = 'cc-cancel'; no.textContent = I18n.t('splEditCancelS');
        no.addEventListener('click', () => this.cancelEdit());
        act.append(ok, no);
      } else {
        if (!c.plug) {
          const ed = document.createElement('button'); ed.type = 'button'; ed.className = 'sl-edit'; ed.textContent = I18n.t('splEdit');
          ed.title = I18n.t('splEditTitle'); ed.addEventListener('click', () => this.editCut(i));
          act.appendChild(ed);
        }
        const b = document.createElement('button'); b.type = 'button'; b.className = 'sl-del'; b.textContent = I18n.t('splDel');
        b.title = I18n.t('splRemove'); b.setAttribute('aria-label', I18n.t('splRemove'));
        b.addEventListener('click', () => this.removeCut(i));
        act.appendChild(b);
      }
      li.appendChild(act);
      if (this.result) { const jr = document.createElement('div'); jr.className = 'sl-join'; const lb = document.createElement('span'); lb.className = 'sl-joinlb'; lb.textContent = I18n.t('splJoinLabel'); jr.append(lb, this.joinSeg(i)); li.appendChild(jr); }
      ul.appendChild(li);
    });
    const hint = $('splitCutHint'); if (hint) hint.hidden = !this.cuts.some((c) => !c.plug);
    this.syncCutHandles();
    const r = $('btnSplitReset'); if (r) r.hidden = !this.cuts.length;
    const tr = $('btnTopReset'); if (tr) tr.hidden = !this.cuts.length;
  }

  renderParts() {
    const ul = $('splitPartList'); if (!ul) return;
    ul.textContent = '';
    if (!this.result) {
      const pc = (this.analysis?.candidates || []).filter((c) => c.cut && c.cut.plug);
      if (!pc.length) { const li = document.createElement('li'); li.className = 'is-empty'; li.textContent = I18n.t('splNoParts'); ul.appendChild(li); return; }
      // preview: the parts the model would fall into if every detected part were cut off (same colours as in the 3D view); a click picks that cut
      const head = document.createElement('li'); head.className = 'is-empty'; head.textContent = I18n.t('splPrevHead'); ul.appendChild(head);
      const solidVol = this.solidInfo ? this.solidInfo.volume : this.solid ? this.solid.volume() : this.analysis.vox.count * this.analysis.vox.vs ** 3;
      const rows = pc.map((c, k) => ({ id: c.id, col: SPLIT_COLORS[(c.id - 1) % SPLIT_COLORS.length], name: I18n.t('splPartName', { n: k + 1 }), sub: I18n.t('splPrevLine', { v: fmtL(c.volume / 1000), h: fmtL(c.height) }), cand: c }));
      const restVol = Math.max(0, solidVol - pc.reduce((a, c) => a + c.volume, 0));
      rows.push({ col: SPLIT_COLORS[pc.length % SPLIT_COLORS.length], name: I18n.t('splPartName', { n: pc.length + 1 }) + ' · ' + I18n.t('splMainPart'), sub: I18n.t('splPrevLine2', { v: fmtL(restVol / 1000) }) });
      rows.forEach((r, i) => {
        const li = document.createElement('li');
        const num = document.createElement('span'); num.className = 'sl-num'; num.textContent = i + 1; num.style.background = r.col; num.style.color = '#0a0d14';
        const main = document.createElement('span'); main.className = 'sl-main';
        const st = document.createElement('strong'); st.textContent = r.name;
        const sub = document.createElement('span'); sub.className = 'sl-sub'; sub.textContent = r.sub;
        main.append(st, sub); li.append(num, main);
        if (r.id != null) {
          li.classList.add('is-clickable'); li.tabIndex = 0;
          li.addEventListener('click', () => this.useCandidate(r.id));
          li.addEventListener('mouseenter', () => this.hoverCandidate(r.id));
          li.addEventListener('mouseleave', () => this.hoverCandidate(null));
        }
        ul.appendChild(li);
      });
      return;
    }
    const bed = ['splitBedX', 'splitBedZ', 'splitBedY'].map((id) => parseFloat($(id)?.value) || 1e9);
    this.result.parts.forEach((p, i) => {
      const d = this.partDims(p);
      const fits = d.x <= bed[0] + 1e-6 && d.z <= bed[1] + 1e-6 && d.y <= bed[2] + 1e-6;
      const vol = Math.abs(this.partVolume(p)) / 1000;
      const li = document.createElement('li');
      li.dataset.part = String(i); li.tabIndex = 0;
      if (this.selected === i) li.classList.add('is-sel');
      const num = document.createElement('span'); num.className = 'sl-num'; num.textContent = i + 1; num.style.background = SPLIT_COLORS[i % SPLIT_COLORS.length]; num.style.color = '#0a0d14';
      const main = document.createElement('span'); main.className = 'sl-main';
      const st = document.createElement('strong'); st.textContent = I18n.t('splPartName', { n: i + 1 });
      const sub = document.createElement('span'); sub.className = 'sl-sub';
      sub.textContent = I18n.t('splDimLine', { x: fmtL(d.x), y: fmtL(d.y), z: fmtL(d.z), v: fmtL(vol) });
      const fit = document.createElement('span'); fit.className = fits ? 'sl-ok' : 'sl-bad';
      fit.textContent = fits ? '✓ ' + I18n.t('splFits') : '✗ ' + I18n.t('splTooBig');
      main.append(st, sub, fit);
      li.append(num, main);
      const col = SPLIT_COLORS[i % SPLIT_COLORS.length];
      li.style.background = `${col}1f`; // soft tint in the colour of its part in the 3D view (no coloured border)
      li.addEventListener('click', () => this.selectPart(this.selected === i ? null : i));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.click(); } });
      ul.appendChild(li);
    });
  }

  partVolume(p) {
    if (p._vol != null) return p._vol;
    const a = p.arrays.positions, t = p.arrays.indices; let v = 0;
    for (let i = 0; i < t.length; i += 3) {
      const A = t[i] * 3, B = t[i + 1] * 3, C = t[i + 2] * 3;
      v += (a[A] * (a[B + 1] * a[C + 2] - a[B + 2] * a[C + 1]) - a[A + 1] * (a[B] * a[C + 2] - a[B + 2] * a[C]) + a[A + 2] * (a[B] * a[C + 1] - a[B + 1] * a[C])) / 6;
    }
    return (p._vol = v);
  }

  renderAxis() {
    document.querySelectorAll('#splitAxisSeg button[data-axis]').forEach((b) => {
      const on = Number(b.dataset.axis) === this.axis;
      b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on));
    });
  }

  renderTilt() {
    const B = frameFor(AXIS_E[this.axis]);
    const dirName = (v) => SLICER_AXIS[v.findIndex((x) => Math.abs(x) > 0.5)];
    const set = (id, valId, labelId, deg, toward) => {
      const el = $(id), out = $(valId), lab = $(labelId);
      if (el && document.activeElement !== el) el.value = String(Math.round(deg));
      if (out) out.textContent = `${Math.round(deg)}°`;
      if (lab) lab.textContent = I18n.t('splTiltToward', { a: toward });
      if (el) el.disabled = !this.analysis;
    };
    set('splitTiltU', 'splitTiltUVal', 'splitTiltULabel', this.tu, dirName(B.u));
    set('splitTiltV', 'splitTiltVVal', 'splitTiltVLabel', this.tv, dirName(B.v));
    const rb = $('btnSplitTiltReset'); if (rb) rb.disabled = !(Math.abs(this.tu) > 0.5 || Math.abs(this.tv) > 0.5);
    const pb = $('btnSplitPosReset'); if (pb) pb.disabled = this.offset == null || Math.abs(this.offset - this.centreOffset()) < 0.05;
  }

  renderPosition(skip = null) {
    const p = this.profile(); const num = $('splitPos'), rng = $('splitPosRange');
    if (!p || this.offset == null) { if (num) num.disabled = true; if (rng) rng.disabled = true; return; }
    for (const el of [num, rng]) {
      if (!el) continue;
      el.disabled = false; el.min = fmt(p.lo, 2); el.max = fmt(p.hi, 2);
      if (el !== skip) el.value = fmt(this.offset, 2);
    }
    { const b = $('splitPosBounds'); if (b) b.textContent = I18n.t('splPosBounds', { lo: fmtL(p.lo, 1), hi: fmtL(p.hi, 1) }); }
  }

  // chart: cross-section area on x, position on y (top = high), as in the 3D view
  renderChart() {
    const svg = $('splitChart'); if (!svg) return;
    const p = this.profile();
    svg.textContent = '';
    if (!p) return;
    const NS = 'http://www.w3.org/2000/svg', W = 300, H = 96;
    const maxA = Math.max(...p.area) || 1, span = p.hi - p.lo || 1;
    const yOf = (h) => H - ((h - p.lo) / span) * H;
    const pts = [`0,${H}`];
    for (let i = 0; i < p.n; i++) {
      const h = (p.binLo ?? p.lo) + (i + 0.5) * p.dz;
      pts.push(`${((p.area[i] / maxA) * (W - 4)).toFixed(1)},${yOf(h).toFixed(1)}`);
    }
    pts.push('0,0');
    const poly = document.createElementNS(NS, 'polygon'); poly.setAttribute('class', 'sc-area');
    poly.setAttribute('points', pts.join(' ')); svg.appendChild(poly);
    const line = (y, cls) => { const l = document.createElementNS(NS, 'line'); l.setAttribute('x1', 0); l.setAttribute('x2', W); l.setAttribute('y1', y); l.setAttribute('y2', y); l.setAttribute('class', cls); svg.appendChild(l); };
    const nn = this.normal();
    const along = (n, d) => { const k = dot3(n, nn); return Math.abs(k) > 0.97 ? (k > 0 ? d : -d) : null; };
    for (const c of this.analysis.candidates) { const h = along(c.n, c.d); if (h != null && h >= p.lo && h <= p.hi) line(yOf(h), 'sc-cand' + (c.id === this.activeCand ? ' is-active' : '')); }
    for (const c of this.cuts) { const h = along(c.n, c.d); if (h != null && h >= p.lo && h <= p.hi) line(yOf(h), 'sc-cand is-active'); }
    if (this.offset != null) line(yOf(this.offset), 'sc-cut');
  }

  bindChart() {
    const svg = $('splitChart'); if (!svg) return;
    let drag = false;
    const at = (e) => {
      const p = this.profile(); if (!p) return;
      const r = svg.getBoundingClientRect();
      const f = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      this.setOffset(p.lo + f * (p.hi - p.lo));
    };
    svg.addEventListener('pointerdown', (e) => { drag = true; svg.setPointerCapture?.(e.pointerId); at(e); });
    svg.addEventListener('pointermove', (e) => { if (drag) at(e); });
    const end = () => { drag = false; };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  }

  // ---------------------------------------------------------------------------------------------- export
  async exportZip() {
    if (!this.result || this.busy) return;
    try { await loadJSZip(); } catch (e) { this.setMsg('JSZip missing', 'err'); return; }
    this.setMsg(I18n.t('splExporting'));
    await tick();
    const orient = $('splitOrient')?.checked;
    const zip = new window.JSZip();
    const base = this.app.currentFileRawName || 'model';
    const toZup = (pos) => { // Y-up -> Z-up like exportModel: rotateX(+90 deg)
      const o = new Float32Array(pos.length);
      for (let i = 0; i < pos.length; i += 3) { o[i] = pos[i]; o[i + 1] = -pos[i + 2]; o[i + 2] = pos[i + 1]; }
      return o;
    };
    let n = 0;
    const add = (name, pos, idx) => {
      const g = new window.THREE.BufferGeometry();
      g.setAttribute('position', new window.THREE.BufferAttribute(toZup(pos), 3));
      g.setIndex(new window.THREE.BufferAttribute(idx, 1));
      g.computeVertexNormals();
      zip.file(name, MeshExporter.toBinarySTL(g)); n++;
    };
    const L = this.layoutBed();
    // single files: standing on the bed (z = 0) and centred on it, so the slicer shows them where they belong
    const cx = L.bx / 2, cy = L.by / 2;
    const toBed = (pos) => { const o = new Float32Array(pos.length); for (let i = 0; i < pos.length; i += 3) { o[i] = pos[i] + cx; o[i + 1] = pos[i + 1]; o[i + 2] = pos[i + 2] - cy; } return o; };
    this.result.parts.forEach((p, i) => add(`${base}_teil${i + 1}.stl`, toBed(this.orientedPart(i).pos), p.arrays.indices));
    // dowels: one file per distinct size (the name says how many to print), lying down along X
    for (const dw of this.dowelItems()) add(dw.name, toBed(dw.pos), dw.idx);
    // ready-made plates: everything arranged inside the bed
    if ($('splitPlate')?.checked !== false) {
      for (let k = 0; k < L.plates; k++) {
        const its = L.items.filter((it) => it.plate === k);
        let nv = 0, nt = 0; its.forEach((it) => { nv += it.pos.length; nt += it.idx.length; });
        const P = new Float32Array(nv), I = new Uint32Array(nt); let vo = 0, io = 0;
        for (const it of its) {
          const pl = this.placed(it, 0); P.set(pl, vo);
          for (let j = 0; j < it.idx.length; j++) I[io + j] = it.idx[j] + vo / 3;
          vo += pl.length; io += it.idx.length;
        }
        add(L.plates > 1 ? `${base}_druckplatte${k + 1}.stl` : `${base}_druckplatte.stl`, P, I);
      }
      // several plates: one more file with all of them side by side (30 mm apart, like the preview), for a single import
      if (L.plates > 1) {
        let nv = 0, nt = 0; L.items.forEach((it) => { nv += it.pos.length; nt += it.idx.length; });
        const P = new Float32Array(nv), I = new Uint32Array(nt); let vo = 0, io = 0;
        for (const it of L.items) {
          const pl = this.placed(it, it.plate * (L.bx + 30)); P.set(pl, vo);
          for (let j = 0; j < it.idx.length; j++) I[io + j] = it.idx[j] + vo / 3;
          vo += pl.length; io += it.idx.length;
        }
        add(`${base}_alle_druckplatten.stl`, P, I);
      }
      // an STL cannot carry plates: 3MF files can
      //  - ..._druckplatten.3mf: all plates in one file, in the layout of Bambu Studio / OrcaSlicer / Anycubic Slicer Next
      //  - ..._druckplatte_N.3mf: one plain 3MF per plate (objects inside the bed) for every other slicer, only when there are several plates
      try {
        const items3 = L.items.map((it, q) => ({ name: it.kind === 'part' ? `${base}_teil${it.part + 1}` : (it.name || 'duebel').replace(/\.stl$/i, '') + `_${q}`, plate: it.plate, pos: toZup(this.placed(it, 0)), idx: it.idx }));
        zip.file(`${base}_druckplatten.3mf`, await buildPlates3MF(window.JSZip, items3, L.plates, L.bx, L.by)); n++;
        if (L.plates > 1) for (let k = 0; k < L.plates; k++) { zip.file(`${base}_druckplatte_${k + 1}.3mf`, await buildPlate3MF(window.JSZip, items3.filter((q) => q.plate === k), `${base} Platte ${k + 1}`)); n++; }
      } catch (e) { console.error('plates 3mf failed', e); }
    }
    let txt = I18n.t('splSettingsTxt', { clr: fmt(parseFloat($('splitClr')?.value) || 0.2, 2) });
    { // heat-set inserts: the files only hold the holes, so what goes into them is written down here
      const ins = (this.result?.joints || []).filter((j) => j.kind === 'insert'), o = this.insertOpts();
      if (ins.length) {
        const hr = headRecess(o.insertThread, o), stud = ins[0].build === 'stud';
        txt += '\r\n' + I18n.t(stud ? 'splSettingsInsStud' : 'splSettingsIns', { n: ins.length, m: fmt(o.insertThread), od: fmt(o.insertOd, 1), len: fmt(o.insertLen, 1), d: fmt(o.insertD, 2), depth: fmt(insertDepth(o), 1), gap: fmt(o.insertGap, 1), l: ins[0].screw || '–', head: hr.type === 'none' ? '' : I18n.t(hr.type === 'csk' ? 'splSettingsInsCsk' : 'splSettingsInsCyl', { d: fmt(hr.r * 2, 1), t: fmt(hr.depth, 1) }) });
      }
    }
    zip.file('druckeinstellungen.txt', txt);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    MeshExporter.downloadFile(blob, `${base}_geteilt.zip`, 'application/zip');
    this.setMsg(I18n.t('splExported', { n }));
  }

  // ---------------------------------------------------------------------------------------------- project (3MF + Metadata/meshdoc.json)
  /** ids of the settings that belong to a project (value or checked state) */
  static INSERT_FIELDS = ['splitInsSize', 'splitInsLen', 'splitInsOd', 'splitInsUnder', 'splitInsNozzle', 'splitInsMat', 'splitInsPocket', 'splitInsGap', 'splitInsAir', 'splitInsCham', 'splitInsBuild', 'splitInsSide', 'splitInsHeadType', 'splitInsHeadPlay', 'splitInsHeadSink'];
  static PROJECT_FIELDS = ['splitDowelOn', ...SplitMode.INSERT_FIELDS, 'splitJoint', 'splitZinkForm', 'splitZinkAngle', 'splitZinkRelief', 'splitZinkCount', 'splitZinkWidth', 'splitZinkDepth', 'splitZinkDir', 'splitLapDepth', 'splitLapWidth', 'splitTongueDepth', 'splitTongueWidth', 'splitFused', 'splitPegSide', 'splitSeparate', 'splitDia', 'splitLen', 'splitClr', 'splitPegAir', 'splitWall', 'splitMinWall', 'splitCount', 'splitOrient', 'splitPlate', 'splitBedView', 'splitBedPreset', 'splitBedX', 'splitBedY', 'splitBedZ'];

  /** the model (as the cuts see it) plus cuts, hand-placed connectors and settings in ONE 3MF: slicers open it as a normal model, MeshDoc continues the work */
  async saveProject() {
    if (!this.geom || this.busy) return;
    try { await loadJSZip(); } catch (e) { this.setMsg('JSZip missing', 'err'); return; }
    this.setMsg(I18n.t('prjSaving')); await tick();
    try {
      const { pos, idx } = this.getArrays();
      const P = new Float32Array(pos.length);
      for (let i = 0; i < pos.length; i += 3) { P[i] = pos[i]; P[i + 1] = -pos[i + 2]; P[i + 2] = pos[i + 1]; }   // Y-up -> Z-up like every export
      const I = idx ? Uint32Array.from(idx) : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
      const settings = {};
      for (const id of SplitMode.PROJECT_FIELDS) { const el = $(id); if (!el) continue; settings[id] = el.type === 'checkbox' ? !!el.checked : el.value; }
      const proj = {
        meshdoc: true, version: 1, app: 'MeshDoc 1.7', savedAt: new Date().toISOString(),
        cuts: JSON.parse(JSON.stringify(this.cuts)), conns: JSON.parse(JSON.stringify(this.conns)), connSeq: this.connSeq,
        partOrient: { ...this.partOrient }, settings,
        note: this.baseOverride ? 'shapes added by click are part of the model' : '',
      };
      const base = (this.app.currentFileRawName || 'model').replace(/_projekt$/i, '');   // a reopened project must not become name_projekt_projekt
      // with cuts applied the slicer gets every part as its own object, lying in the chosen orientation; the uncut model rides along in Metadata/meshdoc_base.bin so MeshDoc can reopen the project
      const toZ = (a) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i += 3) { o[i] = a[i]; o[i + 1] = -a[i + 2]; o[i + 2] = a[i + 1]; } return o; };
      const extra = { 'Metadata/meshdoc.json': null };
      let items = [{ name: base, pos: P, idx: I }];
      if (this.result && this.result.parts.length > 1) {
        const L = this.layoutBed();   // parts lie as chosen (orientation), on the bed, plates side by side like the preview
        items = L.items.filter((it) => it.kind === 'part').map((it) => ({ name: `${base}_teil${it.part + 1}`, pos: toZ(this.placed(it, it.plate * (L.bx + 30))), idx: Uint32Array.from(it.idx) }));
        const bin = new Uint8Array(8 + P.byteLength + I.byteLength); const dv = new DataView(bin.buffer);
        dv.setUint32(0, P.length, true); dv.setUint32(4, I.length, true);
        bin.set(new Uint8Array(P.buffer, P.byteOffset, P.byteLength), 8); bin.set(new Uint8Array(I.buffer, I.byteOffset, I.byteLength), 8 + P.byteLength);
        extra['Metadata/meshdoc_base.bin'] = bin; proj.base = 'Metadata/meshdoc_base.bin';
      }
      extra['Metadata/meshdoc.json'] = JSON.stringify(proj);
      const bytes = await buildPlate3MF(window.JSZip, items, base, extra);
      MeshExporter.downloadFile(new Blob([bytes], { type: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml' }), `${base}_projekt.3mf`, 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml');
      this.setMsg(I18n.t('prjSaved', { n: this.cuts.length }));
    } catch (e) { console.error('save project failed', e); this.setMsg(I18n.t('prjSaveFail'), 'err'); }
  }

  /** called after a 3MF with a MeshDoc project was loaded: restore settings, hand-placed connectors and cuts, then recompute once */
  async openProject(pj) {
    try {
      if (this.mode !== 'split') this.applyMode('split', { push: true });
      const want = this.app.repairedGeometry || this.app.originalGeometry;
      const t0 = Date.now();
      for (;;) {   // wait until the model is analysed (the cut needs the voxel model)
        await new Promise((r) => setTimeout(r, 250));
        if (this.analysis && !this.analysis.detecting && this.geom === want) break;
        if (Date.now() - t0 > 180000) { this.setMsg(I18n.t('prjOpenFail'), 'warn'); return; }
      }
      // settings first (bed preset before the single bed fields), without triggering a recompute per field
      const st = pj.settings || {};
      if ('splitInsHead' in st && !('splitInsHeadType' in st)) st.splitInsHeadType = st.splitInsHead ? 'cyl' : 'none';   // projects from before the head options
      const order = ['splitBedPreset', ...SplitMode.PROJECT_FIELDS.filter((k) => k !== 'splitBedPreset')];
      for (const id of order) {
        if (!(id in st)) continue; const el = $(id); if (!el) continue;
        if (el.type === 'checkbox') el.checked = !!st[id]; else el.value = String(st[id]);
        if (id === 'splitBedPreset') el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      this.syncJointUI(); this.syncBedDims?.();
      clearTimeout(this._autoT); this.autoDirty = false;
      const cuts = Array.isArray(pj.cuts) ? pj.cuts.filter((c) => Array.isArray(c.n) && Number.isFinite(c.d)) : [];
      if (!cuts.length) { this.setMsg(I18n.t('prjOpenedNoCuts')); return; }
      this.conns = Array.isArray(pj.conns) ? pj.conns : []; this.connSeq = pj.connSeq || this.conns.reduce((m, q) => Math.max(m, q.id || 0), 0);
      this.connSel = null; this._seam.clear();
      const ok = await this.recompute(cuts, { loud: true });
      if (!ok) { this.conns = []; this.setMsg(I18n.t('prjOpenFail'), 'warn'); return; }
      this.editIdx = null; this.planeIdle = true;
      if (pj.partOrient && typeof pj.partOrient === 'object') { this.partOrient = { ...pj.partOrient }; this._orCache = new Map(); }
      this.render(); this.pushPlane(); this.syncCutHandles(true); this.updateBed();
      this.app.showToast(I18n.t('prjOpened', { n: cuts.length }), 'success');
    } catch (e) { console.error('open project failed', e); this.setMsg(I18n.t('prjOpenFail'), 'warn'); }
  }

  /** language switch: re-render every dynamic string */
  onLanguageChange() {
    if (this.mode !== 'split') return;
    this.render(); this.syncJointUI?.(); this.renderJointPreview?.(); this.syncFitChips?.();
    if (this.result && !this.busy) this.recompute?.().catch?.(() => {});   // warnings, check box and messages are built while computing: build them again in the new language
  }
}
