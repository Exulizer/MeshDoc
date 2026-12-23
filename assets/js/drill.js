import { I18n as a } from "./i18n.js?v=2.0.103";
import * as T from "three";
import { RayIndex, measureHole, dirFromAngles, basis } from "./drillcore.js?v=6";

const $ = id => document.getElementById(id);
const fmt = (v, d = 1) => v.toFixed(d).replace(".", a.currentLang === "en" ? "." : ",");
const num = el => { const s = String(el.value).trim().replace(",", "."); return s === "" ? NaN : (/^-?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN); };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const MAXTRI = 1500000;

export function initDrill(app) {
  const card = $("drillCard");
  if (!card) return;
  if (!$("drillCss")) { const l = document.createElement("link"); l.id = "drillCss"; l.rel = "stylesheet"; l.href = new URL("../css/drill.css?v=7", import.meta.url).href; document.head.append(l); }
  const ePlanes = $("drillPlanes"), eDirs = $("drillDirs"), eTh = $("drillTheta"), eThN = $("drillThetaN"), ePh = $("drillPhi"), ePhN = $("drillPhiN"), eShift = $("drillShift"), eShiftN = $("drillShiftN"),
    eGrid = $("drillGrid"), eDia = $("drillDia"), eComp = $("drillComp"), eMode = $("drillMode"), eList = $("drillList"), bApply = $("btnDrillApply"), bUndo = $("btnDrillUndo"), eRes = $("drillResult");
  if (!ePlanes || !eList || !bApply) return;

  const mkPlane = () => ({ theta: 0, phi: 0, s: 0, holes: [] });
  let planes = [mkPlane()], act = 0, gridMm = 5, gridAuto = true, newMode = "through", selId = null, seq = 0, active = false, curGeo = null, busy = false, last = null, bbox = null;
  const ixCache = new Map();
  let root = null, quad = null, ghost = null, lastSnap = null, tmr = 0, handles = [], handleMat = null, drag = null;

  /* ---------- Geometrie ---------- */
  const geo = () => app.repairedGeometry || app.originalGeometry;
  function syncGeo() {
    const g = geo();
    if (g !== curGeo) {
      curGeo = g; ixCache.clear(); bbox = null;
      if (g && gridAuto) { g.computeBoundingBox(); const sz = g.boundingBox.getSize(new T.Vector3()), m = Math.max(sz.x, sz.y, sz.z); gridMm = m < 30 ? 1 : m < 80 ? 2 : m < 200 ? 5 : 10; }
      if (!busy) { planes = [mkPlane()]; act = 0; selId = null; }
      if (last && last.geom !== g) { last = null; }
    }
    return g;
  }
  function getIndex(dir) {
    const g = geo(), k = dir.map(x => x.toFixed(5)).join();
    let ix = ixCache.get(k);
    if (!ix) {
      if (ixCache.size > 6) ixCache.delete(ixCache.keys().next().value);
      const p = g.getAttribute("position").array, idx = g.index ? g.index.array : null;
      ix = new RayIndex(p, idx, dir); ixCache.set(k, ix);
    }
    return ix;
  }
  function frame(pl) {
    const g = geo(); if (!bbox) { g.computeBoundingBox(); bbox = g.boundingBox.clone(); }
    const d = dirFromAngles(pl.theta, pl.phi), { e1, e2 } = basis(d);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, w0 = Infinity, w1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const c = [i & 1 ? bbox.max.x : bbox.min.x, i & 2 ? bbox.max.y : bbox.min.y, i & 4 ? bbox.max.z : bbox.min.z];
      const u = dot(c, e1), v = dot(c, e2), w = dot(c, d);
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); w0 = Math.min(w0, w); w1 = Math.max(w1, w);
    }
    return { d, e1, e2, u0, u1, v0, v1, w0, w1, wp: w0 - 2 + pl.s / 100 * (w1 - w0 + 4) };
  }
  const effGrid = fr => { if (!(gridMm > 0)) return 0; let g = gridMm; const ext = Math.max(fr.u1 - fr.u0, fr.v1 - fr.v0); while (ext / g > 120) g *= 2; return g; };

  /* ---------- Messung ---------- */
  const compV = () => { const c = num(eComp); return Number.isFinite(c) ? Math.max(-2, Math.min(2, c)) : 0; };
  function measureOne(pl, h) {
    if (!(h.dia >= 0.5 && h.dia <= 60)) { h.res = { ok: false, warnings: [{ code: "badDia" }] }; return; }
    const fr = frame(pl), r = (h.dia + compV()) / 2;
    const origin = [fr.e1[0] * h.u + fr.e2[0] * h.v + fr.d[0] * fr.wp, fr.e1[1] * h.u + fr.e2[1] * h.v + fr.d[1] * fr.wp, fr.e1[2] * h.u + fr.e2[2] * h.v + fr.d[2] * fr.wp];
    h.res = measureHole(getIndex, { origin, dir: fr.d, r, mode: h.mode, depth: h.depth, walls: h.walls, perp: h.perp }, { wall: 1.2 });
    h.r = r;
  }
  function measurePlane(pl) {
    if (!syncGeo()) return;
    for (const h of pl.holes) measureOne(pl, h);
    for (const h of pl.holes) {
      h.near = [];
      for (const o of pl.holes) if (o !== h && Math.hypot(o.u - h.u, o.v - h.v) < (h.r || 0) + (o.r || 0) + 1.2) h.near.push(o);
    }
  }
  function segDist(p1, q1, p2, q2) {
    const sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]], cl = v => Math.max(0, Math.min(1, v));
    const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2), A = dot(d1, d1), E = dot(d2, d2), F = dot(d2, r);
    let S, Tt;
    if (A <= 1e-12 && E <= 1e-12) return Math.hypot(r[0], r[1], r[2]);
    if (A <= 1e-12) { S = 0; Tt = cl(F / E); }
    else {
      const C = dot(d1, r);
      if (E <= 1e-12) { Tt = 0; S = cl(-C / A); }
      else {
        const B = dot(d1, d2), den = A * E - B * B;
        S = den > 1e-12 ? cl((B * F - C * E) / den) : 0; Tt = (B * S + F) / E;
        if (Tt < 0) { Tt = 0; S = cl(-C / A); } else if (Tt > 1) { Tt = 1; S = cl((B - C) / A); }
      }
    }
    const c1 = [p1[0] + d1[0] * S, p1[1] + d1[1] * S, p1[2] + d1[2] * S], c2 = [p2[0] + d2[0] * Tt, p2[1] + d2[1] * Tt, p2[2] + d2[2] * Tt];
    return Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
  }
  function crossCheck() {
    const all = allHoles().map(x => x.h);
    for (const h of all) h.cross = [];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const A = all[i], B = all[j]; if (!A.res?.ok || !B.res?.ok) continue;
      if (segDist(A.res.p0, A.res.p1, B.res.p0, B.res.p1) < A.r + B.r - 1e-6) {
        const sameDir = Math.abs(dot(A.res.dir, B.res.dir)) > 0.9999;
        if (sameDir && !A.near.includes(B)) A.near.push(B), B.near.push(A);
        if (!sameDir) { A.cross.push(B); B.cross.push(A); }
      }
    }
  }
  const allHoles = () => planes.flatMap(p => p.holes.map(h => ({ p, h })));
  const numOf = h => allHoles().findIndex(x => x.h === h) + 1;

  /* ---------- Status ---------- */
  function statusOf(h) {
    const r = h.res; if (!r) return { text: "", warns: [], bad: false };
    const w = r.warnings || [], W = [];
    for (const x of w) {
      if (x.code === "edge") W.push(a.t("drillWEdge", { n: x.n }));
      else if (x.code === "miss") W.push(a.t("drillWMiss"));
      else if (x.code === "wall") W.push(a.t("drillWWall", { w: fmt(x.w, 1) }));
      else if (x.code === "angle") W.push(a.t("drillWAngle"));
      else if (x.code === "open") W.push(a.t("drillWOpen"));
      else if (x.code === "multi") W.push(a.t("drillWMulti", { n: x.n }));
      else if (x.code === "blindBreak") W.push(a.t("drillWBlind"));
    }
    for (const o of h.near || []) W.push(a.t("drillWNear", { n: numOf(o) }));
    for (const o of h.cross || []) W.push(a.t("drillWCross", { n: numOf(o) }));
    if (!r.ok) {
      const c = w[0]?.code;
      const text = c === "badDia" ? a.t("drillBadDia") : c === "noDepth" ? a.t("drillStNoDepth") : a.t("drillStMiss");
      return { text, warns: c === "badDia" || c === "noDepth" ? [] : W, bad: true };
    }
    let text;
    if (h.mode === "through") text = r.planar ? a.t("drillStFlat", { d: fmt(r.depth.center) }) : a.t(r.edgeHole ? "drillStEdge" : "drillStCurved", { a: fmt(r.depth.min), b: fmt(r.depth.max) });
    else text = r.planar ? a.t("drillStBlindFlat", { d: fmt(h.depth) }) : a.t(r.edgeHole ? "drillStBlindEdge" : "drillStBlindCurved", { d: fmt(h.depth) });
    if (h.perp && r.deviation != null) text += a.t("drillStPerp", { a: fmt(r.deviation, 0) });
    else if (r.angle > 2) text += a.t("drillStAngle", { a: fmt(r.angle, 0) });
    return { text, warns: W, bad: false };
  }

  /* ---------- Liste ---------- */
  function mkField(label, value, ph, onChange) {
    const l = el("label", "drill-f"), s = el("span", null, label), i = el("input", "field-input");
    i.type = "text"; i.inputMode = "decimal"; i.autocomplete = "off"; i.value = value; i.placeholder = ph; i.setAttribute("aria-label", label);
    i.addEventListener("change", () => onChange(num(i), i)); i.addEventListener("keydown", e => { if (e.key === "Enter") i.blur(); });
    l.append(s, i); return l;
  }
  function chip(label, on, fn) { const b = el("button", "btn btn-secondary" + (on ? " is-on" : ""), label); b.type = "button"; b.addEventListener("click", fn); return b; }
  function buildRow(h) {
    const row = el("div", "drill-hole"); row.dataset.id = h.id; row.setAttribute("role", "listitem");
    const head = el("div", "drill-head"), n = el("span", "drill-n"), st = el("span", "drill-st");
    head.append(n, st);
    const ctl = el("div", "drill-ctl");
    const f1 = mkField(a.t("drillDiaL"), String(h.dia).replace(".", a.currentLang === "en" ? "." : ","), "5,0", (v) => { h.dia = v; remeasureHole(h); });
    ctl.append(f1);
    if (h.mode === "blind") ctl.append(mkField(a.t("drillDepthL"), String(h.depth).replace(".", a.currentLang === "en" ? "." : ","), "10,0", (v) => { h.depth = v; remeasureHole(h); }));
    const seg = el("div", "drill-seg");
    seg.append(chip(a.t("drillThrough"), h.mode === "through", () => { h.mode = "through"; remeasureHole(h, true); }), chip(a.t("drillBlind"), h.mode === "blind", () => { h.mode = "blind"; if (!(h.depth > 0)) h.depth = 10; remeasureHole(h, true); }));
    ctl.append(seg);
    const act2 = el("div", "drill-act");
    act2.append(chip(a.t("drillPerp"), h.perp, () => { h.perp = !h.perp; remeasureHole(h, true); }));
    if (h.mode === "through" && (h.walls === "all" || (h.res && h.res.walls > 1))) act2.append(chip(h.walls === "all" ? a.t("drillAllWalls") : a.t("drillFirstWall"), h.walls === "all", () => { h.walls = h.walls === "all" ? "first" : "all"; remeasureHole(h, true); }));
    const tubeOn = h.mode === "through" && h.walls === "all" && h.res && h.res.gaps && h.res.gaps.length;
    const act3 = tubeOn ? el("div", "drill-act") : null;
    if (act3) {
      act3.append(chip(a.t("drillTube"), h.tube !== false, () => { h.tube = h.tube === false; paintRows(); renderList(); }));
      if (h.tube !== false) act3.append(mkField(a.t("drillTubeL"), String(h.tubeT || 1.6).replace(".", a.currentLang === "en" ? "." : ","), "1,6", (v) => { h.tubeT = Math.min(5, Math.max(0.8, v)); renderAll(); }));
    }
    const bm = el("button", "btn btn-secondary", a.t("drillRemeasure")); bm.type = "button"; bm.addEventListener("click", () => { ixCache.clear(); bbox = null; remeasureHole(h); });
    const bd = el("button", "btn btn-secondary", a.t("drillDel")); bd.type = "button"; bd.addEventListener("click", () => removeHole(h));
    act2.append(bm, bd); ctl.append(act2); if (act3) ctl.append(act3);
    const warn = el("div", "drill-warn"); warn.setAttribute("role", "status");
    row.append(head, ctl, warn);
    row.addEventListener("click", () => select(h.id, false));
    return row;
  }
  function paintRows() {
    crossCheck();
    const rows = [...eList.querySelectorAll(".drill-hole:not(.is-out)")];
    for (const row of rows) {
      const f = allHoles().find(x => x.h.id === Number(row.dataset.id)); if (!f) continue;
      const h = f.h, s = statusOf(h);
      row.querySelector(".drill-n").textContent = numOf(h);
      row.querySelector(".drill-st").textContent = (a.t("drillHoleN", { n: numOf(h) }) + ": ") + s.text;
      const wn = row.querySelector(".drill-warn"); wn.textContent = "";
      for (const t of s.warns) wn.append(el("div", null, t));
      row.classList.toggle("is-sel", h.id === selId);
      row.classList.toggle("has-warn", s.warns.length > 0 && !s.bad);
      row.classList.toggle("is-bad", s.bad);
    }
    const n = allHoles().length;
    bApply.disabled = busy || !n;
    if (!busy && !eRes.dataset.keep) eRes.textContent = n && planes.length > 1 ? a.t("drillSummary", { n, m: planes.filter(p => p.holes.length).length }) : "";
  }
  function renderList() {
    eList.textContent = "";
    const pl = planes[act];
    if (!pl.holes.length) eList.append(el("p", "drill-empty", a.t("drillEmpty")));
    for (const h of pl.holes) eList.append(buildRow(h));
    paintRows();
  }
  function renderPlanes() {
    ePlanes.textContent = "";
    planes.forEach((p, i) => ePlanes.append(chip(a.t("drillPlaneN", { n: i + 1 }), i === act, () => { act = i; selId = null; syncControls(); renderAll(); })));
    if (planes.length < 6) ePlanes.append(chip(a.t("drillAddPlane"), false, () => { planes.push(Object.assign(mkPlane(), { theta: planes[act].theta, phi: planes[act].phi })); act = planes.length - 1; selId = null; syncControls(); renderAll(); }));
    if (planes.length > 1) ePlanes.append(chip(a.t("drillDelPlane"), false, () => { planes.splice(act, 1); act = Math.max(0, act - 1); selId = null; syncControls(); renderAll(); }));
  }
  function syncControls() {
    const p = planes[act];
    if (geo()) { const fr = frame(p); eShiftN.value = fmt(fr.wp - fr.w0, 1); }
    eTh.value = p.theta; eThN.value = String(p.theta); ePh.value = p.phi; ePhN.value = String(p.phi); eShift.value = p.s;
    eDirs.querySelectorAll("button").forEach(b => b.classList.toggle("is-on", Number(b.dataset.th) === p.theta && Number(b.dataset.ph) === p.phi));
    eGrid.querySelectorAll("button").forEach(b => b.classList.toggle("is-on", Number(b.dataset.g) === gridMm));
    eMode.querySelectorAll("button").forEach(b => b.classList.toggle("is-on", b.dataset.m === newMode));
  }
  function renderAll() { renderPlanes(); renderList(); overlay(); }

  /* ---------- Löcher ---------- */
  function remeasureHole(h, rebuild) {
    const f = allHoles().find(x => x.h === h); if (!f) return;
    measurePlane(f.p);
    if (rebuild) renderList(); else paintRows();
    overlay();
  }
  function select(id, scroll) {
    selId = id; paintRows(); overlay();
    if (scroll) eList.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  function removeHole(h) {
    const row = eList.querySelector(`[data-id="${h.id}"]`);
    const done = () => { for (const p of planes) { const i = p.holes.indexOf(h); if (i >= 0) { p.holes.splice(i, 1); measurePlane(p); } } if (selId === h.id) selId = null; renderList(); overlay(); };
    if (row) { row.classList.add("is-out"); setTimeout(done, 190); } else done();
  }
  function addHole(pl, u, v) {
    const dia = num(eDia), h = { id: ++seq, u, v, dia: Number.isFinite(dia) ? dia : 5, mode: newMode, depth: newMode === "blind" ? 10 : NaN, walls: "first", perp: false, res: null, near: [] };
    pl.holes.push(h); selId = h.id; measurePlane(pl); renderList(); overlay();
    eList.querySelector(`[data-id="${h.id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  /* ---------- Viewer ---------- */
  const viewer = () => app.viewer;
  const curMesh = () => { const v = viewer(); const o = v.originalMesh?.visible && !v.repairedMesh?.visible; return o ? v.originalMesh : (v.repairedMesh || v.originalMesh); };
  function disposeRoot() {
    if (!root) return;
    for (const c of [...root.children]) { root.remove(c); c.traverse(o => { o.geometry?.dispose(); const m = o.material; if (m) { m.map?.dispose(); m.dispose(); } }); }
  }
  let labels = [], hookSet = false;
  function labelMesh(n, size, col) {
    const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d");
    x.fillStyle = col; x.beginPath(); x.arc(32, 32, 28, 0, 6.2832); x.fill(); x.fillStyle = "#04121a"; x.font = "700 34px sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(String(n), 32, 34);
    const mm = new T.Mesh(new T.PlaneGeometry(size, size), new T.MeshBasicMaterial({ map: new T.CanvasTexture(c), transparent: true, depthTest: false, depthWrite: false }));
    mm.renderOrder = 12; labels.push(mm); return mm;
  }
  function billboard() {
    if (!root || !root.visible || !labels.length) return;
    const q = viewer().camera.quaternion, rq = root.getWorldQuaternion(new T.Quaternion()).invert();
    for (const l of labels) l.quaternion.copy(rq.clone().multiply(q));
  }
  const visible = () => active && card.offsetParent !== null && !!geo();
  function overlay() {
    const v = viewer(); if (!v) return;
    if (!root) { root = new T.Group(); root.userData.drill = true; v.scene.add(root); }
    if (!hookSet && v._frameHooks) { hookSet = true; v._frameHooks.push(billboard); }
    crossCheck(); disposeRoot(); quad = null; ghost = null; labels = []; handles = []; handleMat = null;
    if (!visible()) { root.visible = false; v.requestRender?.(); return; }
    const mesh = curMesh(); if (!mesh) return;
    root.visible = true; root.position.copy(mesh.position); root.quaternion.copy(mesh.quaternion); root.scale.copy(mesh.scale); root.updateMatrixWorld(true);
    const pl = planes[act], fr = frame(pl), ext = Math.max(fr.u1 - fr.u0, fr.v1 - fr.v0, 1), diag = Math.hypot(ext, fr.w1 - fr.w0);
    // Ebene mit Raster
    const m = Math.max(10, ext * 0.1), u0 = fr.u0 - m, u1 = fr.u1 + m, v0 = fr.v0 - m, v1 = fr.v1 + m;
    const pg = new T.Group(); pg.matrixAutoUpdate = false;
    pg.matrix.makeBasis(new T.Vector3(...fr.e1), new T.Vector3(...fr.e2), new T.Vector3(...fr.d)); pg.matrix.setPosition(fr.d[0] * fr.wp, fr.d[1] * fr.wp, fr.d[2] * fr.wp);
    const qg = new T.PlaneGeometry(u1 - u0, v1 - v0); qg.translate((u0 + u1) / 2, (v0 + v1) / 2, 0);
    quad = new T.Mesh(qg, new T.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.1, side: T.DoubleSide, depthWrite: false }));
    quad.renderOrder = 8; pg.add(quad);
    const g = effGrid(fr) || 10, pts = [];
    for (let u = fr.u0 - Math.floor(m / g) * g; u <= u1 + 1e-6; u += g) pts.push(u, v0, 0, u, v1, 0);
    for (let w = fr.v0 - Math.floor(m / g) * g; w <= v1 + 1e-6; w += g) pts.push(u0, w, 0, u1, w, 0);
    const lg = new T.BufferGeometry(); lg.setAttribute("position", new T.Float32BufferAttribute(pts, 3));
    const lines = new T.LineSegments(lg, new T.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.32, depthWrite: false })); lines.renderOrder = 9; pg.add(lines);
    // Griff zum Verschieben der Ebene entlang der Bohrrichtung
    {
      const L = Math.max(diag * 0.14, 7), hr = Math.max(diag * 0.009, 0.6), cx = u1 - m * 0.5, cy = v0 + m * 0.5;
      const hm = new T.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.95, depthTest: false });
      const shaft = new T.Mesh(new T.CylinderGeometry(hr, hr, 2 * L, 16), hm); shaft.rotation.x = Math.PI / 2; shaft.position.set(cx, cy, 0);
      const c1 = new T.Mesh(new T.CylinderGeometry(0, hr * 3, hr * 7, 20), hm), c2 = new T.Mesh(new T.CylinderGeometry(0, hr * 3, hr * 7, 20), hm);
      c1.rotation.x = -Math.PI / 2; c1.position.set(cx, cy, -(L + hr * 3.5)); c2.rotation.x = Math.PI / 2; c2.position.set(cx, cy, L + hr * 3.5);
      for (const m of [shaft, c1, c2]) { m.renderOrder = 11; pg.add(m); }
      handles = [shaft, c1, c2]; handleMat = hm;
    }
    // Zielmarke: zeigt beim Anpeilen den Rasterpunkt, auf den das Loch einrastet
    {
      const dv = num(eDia), rr = Math.max((Number.isFinite(dv) ? dv : 5) / 2, 0.3), cl = Math.max(rr * 1.8, 1.2), lt = Math.max(rr * 0.08, 0.08);
      const gm = new T.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: T.DoubleSide });
      ghost = new T.Group();
      const parts = [new T.Mesh(new T.RingGeometry(rr, rr + Math.max(rr * 0.25, 0.25), 40), gm), new T.Mesh(new T.PlaneGeometry(2 * cl, 2 * lt), gm), new T.Mesh(new T.PlaneGeometry(2 * lt, 2 * cl), gm)];
      for (const m of parts) { m.renderOrder = 13; ghost.add(m); }
      ghost.visible = false; pg.add(ghost);
      if (lastSnap) { ghost.position.set(lastSnap.u - 0, lastSnap.v - 0, 0.02); ghost.visible = true; }
    }
    root.add(pg);
    // Löcher aller Ebenen
    const size = Math.max(diag * 0.045, 5), Y = new T.Vector3(0, 1, 0);
    for (const p of planes) for (const h of p.holes) {
      const r = h.res; if (!r) continue;
      const n = numOf(h), s = statusOf(h), sel = h.id === selId;
      const col = !r.ok ? 0xef4444 : s.warns.length ? 0xf59e0b : 0x22d3ee;
      if (r.ok) {
        const p0 = new T.Vector3(...r.p0), p1 = new T.Vector3(...r.p1), len = p0.distanceTo(p1), dirv = p1.clone().sub(p0).normalize();
        const cg = new T.CylinderGeometry(h.r, h.r, len, 40, 1, false);
        const cm = new T.Mesh(cg, new T.MeshBasicMaterial({ color: col, transparent: true, opacity: sel ? 0.7 : 0.42, depthTest: false, depthWrite: false }));
        cm.position.copy(p0.clone().add(p1).multiplyScalar(0.5)); cm.quaternion.setFromUnitVectors(Y, dirv); cm.renderOrder = 10; root.add(cm);
      }
      if (r.ok && h.mode === "through" && h.walls === "all" && h.tube !== false && r.gaps && r.gaps.length) {
        const ro = h.r + Math.min(5, Math.max(0.8, h.tubeT || 1.6));
        for (const gp of r.gaps) {
          const s0 = gp.a - gp.e, s1 = gp.b + gp.e, cc = r.origin.map((o, i) => o + r.dir[i] * (s0 + s1) / 2);
          const tm = new T.Mesh(new T.CylinderGeometry(ro, ro, s1 - s0, 40, 1, false), new T.MeshBasicMaterial({ color: 0x84cc16, transparent: true, opacity: sel ? 0.4 : 0.22, depthTest: false, depthWrite: false }));
          tm.userData.tube = true; tm.position.set(cc[0], cc[1], cc[2]); tm.quaternion.setFromUnitVectors(Y, new T.Vector3(...r.dir)); tm.renderOrder = 9; root.add(tm);
        }
      }
      const lf = frame(p), lp = [lf.e1[0] * h.u + lf.e2[0] * h.v + lf.d[0] * lf.wp, lf.e1[1] * h.u + lf.e2[1] * h.v + lf.d[1] * lf.wp, lf.e1[2] * h.u + lf.e2[2] * h.v + lf.d[2] * lf.wp];
      const lb = labelMesh(n, size, r.ok ? "#0ea5e9" : "#ef4444"); lb.position.set(lp[0] - lf.d[0] * size * 0.6, lp[1] - lf.d[1] * size * 0.6, lp[2] - lf.d[2] * size * 0.6); root.add(lb);
    }
    v.requestRender?.();
  }
  /* Ebene per Maus entlang der Bohrrichtung ziehen */
  function ndcOf(e, c) { const r = c.getBoundingClientRect(); return new T.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); }
  function pickHandle(e, c) {
    if (!handles.length) return false;
    const rc = new T.Raycaster(); rc.setFromCamera(ndcOf(e, c), viewer().camera);
    return rc.intersectObjects(handles, false).length > 0;
  }
  function lineParam(e, c, C, d) {
    const rc = new T.Raycaster(); rc.setFromCamera(ndcOf(e, c), viewer().camera);
    const o = root.worldToLocal(rc.ray.origin.clone()), r = root.worldToLocal(rc.ray.origin.clone().add(rc.ray.direction)).sub(o).normalize();
    const w = [C[0] - o.x, C[1] - o.y, C[2] - o.z], rr = [r.x, r.y, r.z], b = dot(d, rr), dd = dot(d, w), ee = dot(rr, w), den = 1 - b * b;
    if (Math.abs(den) < 1e-4) return null;
    return (b * ee - dd) / den;
  }
  function startDrag(e, c) {
    const pl = planes[act], fr = frame(pl), C = [fr.d[0] * fr.wp, fr.d[1] * fr.wp, fr.d[2] * fr.wp], t0 = lineParam(e, c, C, fr.d);
    if (t0 == null) return;
    drag = { C, d: fr.d, wp0: fr.wp, t0, w0: fr.w0, ext: fr.w1 - fr.w0 + 4, pl };
    c.style.cursor = "grabbing";
    const mv = ev => {
      if (!drag) return; const t = lineParam(ev, c, drag.C, drag.d); if (t == null) return;
      drag.pl.s = clamp((drag.wp0 + (t - drag.t0) - (drag.w0 - 2)) / drag.ext * 100, 0, 100); syncControls(); redo();
    };
    const up = () => { drag = null; c.style.cursor = ""; window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  }
  /* Rasterpunkt unter der Maus; liefert auch ein vorhandenes Loch an dieser Stelle */
  function snapAt(e, c) {
    if (!quad || !root) return null;
    const rc = new T.Raycaster(); rc.setFromCamera(ndcOf(e, c), viewer().camera);
    const hit = rc.intersectObject(quad, false)[0]; if (!hit) return null;
    const lp = root.worldToLocal(hit.point.clone()), pl = planes[act], fr = frame(pl);
    let u = dot([lp.x, lp.y, lp.z], fr.e1), v = dot([lp.x, lp.y, lp.z], fr.e2);
    const g = effGrid(fr);
    if (g > 0) { u = fr.u0 + Math.round((u - fr.u0) / g) * g; v = fr.v0 + Math.round((v - fr.v0) / g) * g; }
    const near = pl.holes.find(h => Math.hypot(h.u - u, h.v - v) <= Math.max(h.r || 1, 1) + 0.5) || null;
    return { u, v, near };
  }
  /* Vorhandenes Loch per Maus verschieben, rastet auf dem Raster ein */
  let hdrag = null;
  function startHoleDrag(e, c, h) {
    const pl = planes[act]; hdrag = { h, pl, moved: false, raf: 0 }; c.style.cursor = "grabbing";
    const mv = ev => {
      if (!hdrag) return;
      const sp = snapAt(ev, c); if (!sp) return;
      if (Math.abs(sp.u - h.u) < 1e-9 && Math.abs(sp.v - h.v) < 1e-9) return;
      h.u = sp.u; h.v = sp.v; hdrag.moved = true; lastSnap = { u: sp.u, v: sp.v };
      if (!hdrag.raf) hdrag.raf = requestAnimationFrame(() => { if (!hdrag) return; hdrag.raf = 0; measurePlane(pl); overlay(); });
    };
    const up = () => {
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      const d = hdrag; hdrag = null; c.style.cursor = ""; if (!d) return;
      if (d.raf) cancelAnimationFrame(d.raf);
      if (d.moved) { measurePlane(pl); renderList(); overlay(); } else select(h.id, true);
    };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  }
  /* Klick aufs Raster */
  let down = null;
  function bindCanvas() {
    const c = viewer()?.renderer?.domElement; if (!c || c._drillBound) return; c._drillBound = true;
    (c.parentElement || c).addEventListener("pointerdown", e => {
      if (e.button !== 0 || !visible() || busy || !pickHandle(e, c)) return;
      e.stopPropagation(); e.preventDefault(); startDrag(e, c);
    }, true);
    c.addEventListener("pointermove", e => {
      if (drag || hdrag || !visible() || e.buttons) return;
      const hit = pickHandle(e, c); c.style.cursor = hit ? "grab" : "";
      if (handleMat) { handleMat.color.set(hit ? 0xfde68a : 0xfacc15); viewer().requestRender?.(); }
      const sp = hit ? null : snapAt(e, c);
      lastSnap = sp ? { u: sp.u, v: sp.v } : null;
      if (ghost) { ghost.visible = !!sp; if (sp) ghost.position.set(sp.u, sp.v, 0.02); viewer().requestRender?.(); }
      if (sp && !hit) c.style.cursor = sp.near ? "grab" : "crosshair";
    });
    c.addEventListener("pointerleave", () => { lastSnap = null; if (ghost) { ghost.visible = false; viewer()?.requestRender?.(); } });
    (c.parentElement || c).addEventListener("pointerdown", e => {
      if (e.button !== 0 || !visible() || busy || drag || pickHandle(e, c)) return;
      const sp = snapAt(e, c); if (!sp || !sp.near) return;
      e.stopPropagation(); e.preventDefault(); startHoleDrag(e, c, sp.near);
    }, true);
    c.addEventListener("click", e => { if (visible()) e.stopPropagation(); });
    c.addEventListener("pointerdown", e => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
    c.addEventListener("pointerup", e => {
      if (!down || down.b !== 0 || !visible() || !quad || busy) { down = null; return; }
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y); down = null;
      if (moved > 5) return;
      const sp = snapAt(e, c); if (!sp) return; const pl = planes[act], u = sp.u, v = sp.v;
      const near = pl.holes.find(h => Math.hypot(h.u - u, h.v - v) <= Math.max(h.r || 1, 1) + 0.5);
      if (near) { select(near.id, true); return; }
      addHole(pl, u, v);
    });
  }

  /* ---------- Bohren ---------- */
  function setMsg(t, keep) { eRes.textContent = t; if (keep) eRes.dataset.keep = "1"; else delete eRes.dataset.keep; }
  async function apply() {
    if (busy) return;
    if (app.wallsBusy) { setMsg(a.t("drillWait")); return; }
    const g = syncGeo(); if (!g) { setMsg(a.t("drillNoModel")); return; }
    const all = allHoles(); if (!all.length) { setMsg(a.t("drillNoHoles")); return; }
    ixCache.clear(); bbox = null;
    for (const p of planes) measurePlane(p);
    const bad = all.findIndex(x => !x.h.res || !x.h.res.ok);
    if (bad >= 0) {
      const bh = all[bad]; act = planes.indexOf(bh.p); selId = bh.h.id; syncControls(); renderAll();
      setMsg(a.t("drillBad", { n: bad + 1, why: statusOf(bh.h).text }), true);
      eList.querySelector(`[data-id="${bh.h.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    const tris = g.index ? g.index.count / 3 : g.getAttribute("position").count / 3;
    if (tris > MAXTRI) { setMsg(a.t("checkTooBig", { max: "1.500.000" })); return; }
    busy = true; bApply.disabled = true; setMsg(a.t("drillRunning"), true);
    await new Promise(r => setTimeout(r, 30));
    const dels = [];
    try {
      const [{ loadManifold }, { weldMesh }] = await Promise.all([import("./csg.js?v=2.0.32"), import("./weld.js?v=2.0.32")]);
      const G = await loadManifold(), { Manifold, Mesh } = G;
      const pa = g.getAttribute("position").array;
      const w = weldMesh(pa instanceof Float32Array ? pa : Float32Array.from(pa), g.index ? Uint32Array.from(g.index.array) : null, 1e-4);
      let m = new Manifold(new Mesh({ numProp: 3, vertProperties: w.positions, triVerts: w.indices })); dels.push(m);
      if (m.status() === "NoError" && !m.isEmpty() && m.volume() < 0) {
        const ind = Uint32Array.from(w.indices);
        for (let i = 0; i < ind.length; i += 3) { const t = ind[i + 1]; ind[i + 1] = ind[i + 2]; ind[i + 2] = t; }
        m = new Manifold(new Mesh({ numProp: 3, vertProperties: w.positions, triVerts: ind })); dels.push(m);
      }
      if (m.status() !== "NoError" || m.isEmpty()) { setMsg(a.t("drillNotClosed")); return; }
      const v0 = Math.abs(m.volume());
      for (const { p, h } of all) {
        const r = h.res, d = r.dir, { e1, e2 } = basis(d), len = Math.hypot(r.p1[0] - r.p0[0], r.p1[1] - r.p0[1], r.p1[2] - r.p0[2]);
        const seg = Math.min(180, Math.max(64, Math.ceil(h.r * 12)));
        const cyl = Manifold.cylinder(len, h.r, h.r, seg, false); dels.push(cyl);
        const tc = cyl.transform([e1[0], e1[1], e1[2], 0, e2[0], e2[1], e2[2], 0, d[0], d[1], d[2], 0, r.p0[0], r.p0[1], r.p0[2], 1]); dels.push(tc);
        if (h.mode === "through" && h.walls === "all" && h.tube !== false && r.gaps && r.gaps.length) {
          const tt = Math.min(5, Math.max(0.8, h.tubeT || 1.6)), ro = h.r + tt;
          for (const gp of r.gaps) {
            const L = gp.b - gp.a + 2 * gp.e;
            const tube = Manifold.cylinder(L, ro, ro, Math.min(180, Math.max(64, Math.ceil(ro * 12))), false); dels.push(tube);
            const tt2 = tube.transform([e1[0], e1[1], e1[2], 0, e2[0], e2[1], e2[2], 0, d[0], d[1], d[2], 0, r.origin[0] + d[0] * (gp.a - gp.e), r.origin[1] + d[1] * (gp.a - gp.e), r.origin[2] + d[2] * (gp.a - gp.e), 1]); dels.push(tt2);
            const mu = m.add(tt2); dels.push(mu); m = mu;
          }
        }
        const nx = m.subtract(tc); dels.push(nx);
        if (nx.status() !== "NoError" || nx.isEmpty()) { setMsg(a.t("drillFail")); return; }
        m = nx;
      }
      const v1 = Math.abs(m.volume()), mm = m.getMesh(), np = mm.numProp, vp = mm.vertProperties, nv = vp.length / np, X = new Float32Array(nv * 3);
      for (let i = 0; i < nv; i++) { X[3 * i] = vp[i * np]; X[3 * i + 1] = vp[i * np + 1]; X[3 * i + 2] = vp[i * np + 2]; }
      const R = Uint32Array.from(mm.triVerts);
      const Z = { geom: app.repairedGeometry, base: app.baseFullDetailGeometry, hasAuto: app.hasAutoRepaired, smooth: false, orig: app.originalGeometry, kind: "drill" };
      const q = app.geometryFromArrays(X, R);
      app.applyShellResult(q); app.clearChecks(); app.fixUndo = Z;
      last = { geom: app.repairedGeometry || app.originalGeometry };
      planes = [mkPlane()]; act = 0; selId = null; curGeo = last.geom; ixCache.clear(); bbox = null;
      bUndo.disabled = false;
      window.dispatchEvent(new CustomEvent("meshdoc:edit", { detail: { kind: "drill", on: true } }));
      const n = all.length, up = v1 > v0, vol = fmt(Math.abs(v0 - v1) / 1000, 2);
      setMsg(a.t(up ? (n === 1 ? "drillDoneUp1" : "drillDoneUpN") : (n === 1 ? "drillDone1" : "drillDoneN"), { n, v: vol }), true);
      app.showToast?.(a.t("drillToast"), "success");
      syncControls(); renderAll();
    } catch (e) {
      console.warn("Drill failed:", e); setMsg(a.t("drillFail"));
    } finally {
      dels.forEach(x => { try { x.delete?.(); } catch { } });
      busy = false; paintRows();
    }
  }
  const syncUndo = () => { bUndo.disabled = !(app.fixUndo && app.fixUndo.kind === "drill"); };
  window.addEventListener("meshdoc:undostack", syncUndo);
  bApply.addEventListener("click", apply);
  bUndo.addEventListener("click", () => {
    if (!app.fixUndo || app.fixUndo.kind !== "drill") { bUndo.disabled = true; return; }
    app.undoFix(); last = null; setMsg(""); syncUndo();
    window.dispatchEvent(new CustomEvent("meshdoc:edit", { detail: { kind: "drill", on: false } }));
    curGeo = null; syncGeo(); renderAll();
  });

  /* ---------- Bedienung ---------- */
  const redo = () => { clearTimeout(tmr); tmr = setTimeout(() => { measurePlane(planes[act]); paintRows(); overlay(); }, 40); };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function setAngles(th, ph) { const p = planes[act]; p.theta = th; p.phi = ph; syncControls(); redo(); }
  eDirs.addEventListener("click", e => { const b = e.target.closest("button"); if (b) setAngles(Number(b.dataset.th), Number(b.dataset.ph)); });
  eTh.addEventListener("input", () => setAngles(Number(eTh.value), planes[act].phi));
  ePh.addEventListener("input", () => setAngles(planes[act].theta, Number(ePh.value)));
  eThN.addEventListener("change", () => { const v = num(eThN); setAngles(Number.isFinite(v) ? clamp(Math.round(v), 0, 180) : planes[act].theta, planes[act].phi); });
  ePhN.addEventListener("change", () => { const v = num(ePhN); setAngles(planes[act].theta, Number.isFinite(v) ? ((Math.round(v) % 360) + 360) % 360 : planes[act].phi); });
  eShift.addEventListener("input", () => { planes[act].s = Number(eShift.value); syncControls(); redo(); });
  eShiftN.addEventListener("change", () => {
    const v = num(eShiftN), pl = planes[act]; if (!Number.isFinite(v) || !geo()) { syncControls(); return; }
    const fr = frame(pl); pl.s = clamp((v + 2) / (fr.w1 - fr.w0 + 4) * 100, 0, 100); syncControls(); redo();
  });
  eGrid.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; gridMm = Number(b.dataset.g); gridAuto = false; syncControls(); overlay(); });
  eMode.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; newMode = b.dataset.m; syncControls(); });
  eComp.addEventListener("change", () => { for (const p of planes) measurePlane(p); paintRows(); overlay(); });

  window.addEventListener("meshdoc:tool", e => { active = e.detail?.tool === "drill"; bindCanvas(); syncGeo(); if (active) { syncControls(); renderAll(); } else overlay(); });
  window.addEventListener("meshdoc:model-loaded", () => { gridAuto = true; planes = [mkPlane()]; act = 0; selId = null; last = null; bUndo.disabled = true; curGeo = null; ixCache.clear(); bbox = null; setMsg(""); syncControls(); renderAll(); });
  document.addEventListener("languagechange", renderAll);
  if (window.ResizeObserver) new ResizeObserver(() => { if (active) overlay(); }).observe(card);
  syncControls(); renderAll();
}
