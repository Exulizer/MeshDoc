import * as THREE from 'three';
import { I18n } from './i18n.js?v=2.0.0';

/**
 * splitview.js – everything the split mode draws in the 3D viewer:
 *   base model (neutral), cut-plane preview, candidate outlines with number chips, the two halves coloured by a clipping
 *   preview, the finished parts (exploded on demand), dowels and part labels. Lives in its own group so the repair view
 *   is untouched; the repair meshes are hidden while split mode is on.
 */
export const SPLIT_COLORS = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#facc15', '#fb7185', '#2dd4bf', '#f97316', '#60a5fa', '#a3e635', '#e879f9'];

const ARW = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const MOVE_SVG = `<svg class="chip-ic" viewBox="0 0 16 16" width="14" height="14" ${ARW}><path d="M8 2v12M5 5l3-3 3 3M5 11l3 3 3-3"/></svg>`;
const ROT_SVG = `<svg class="chip-ic" viewBox="0 0 16 16" width="14" height="14" ${ARW}><path d="M3 9a5 5 0 0 1 10 0M1.5 7.5L3 9.5l2-1.5M14.5 7.5L13 9.5 11 8"/></svg>`;

export class SplitView {
  constructor(viewer) {
    this.viewer = viewer;
    this.group = new THREE.Group();
    this.group.visible = false;
    viewer.scene.add(this.group);
    this.active = false;
    this.base = null;            // neutral mesh of the model
    this.baseGeom = null;
    this.bbox = null;
    this.previewMeshes = [];
    this.planeObj = null;
    this.candGroup = new THREE.Group();
    this.partGroup = new THREE.Group();
    this.dowelGroup = new THREE.Group();
    this.connGroup = new THREE.Group();   // hand-placed connectors (ghost bodies seen through the model) and the seam outline
    this.bedGroup = new THREE.Group();    // print-bed preview: plates + the parts laid out flat on them
    this.group.add(this.candGroup, this.partGroup, this.dowelGroup, this.connGroup, this.bedGroup);
    this.ghost = null;
    this.cutGroup = new THREE.Group(); this.group.add(this.cutGroup); this.cutHandles = []; this.cutCb = null;   // applied plane cuts: a plane + a draggable number chip each
    this.jointGroup = new THREE.Group(); this.group.add(this.jointGroup); this.jointMarks = []; this.partOpacity = 1;
    this.bedOn = false; this.bedMeshes = []; this.bedCenters = [];
    this.parts = [];             // [{mesh, center:Vector3, offset}]
    this.dowels = [];            // [{mesh, base:Vector3, partIdx:[...]}]
    this.explode = 0;
    this.labels = [];            // [{el, world:()=>Vector3}]
    this.selected = null;
    this.pickCb = null;

    this.baseMat = new THREE.MeshStandardMaterial({ color: 0x8fa3b8, roughness: 0.4, metalness: 0.1, flatShading: true, side: THREE.DoubleSide });
    this.layer = document.createElement('div');
    this.layer.className = 'split-label-layer';
    this.layer.setAttribute('aria-hidden', 'true');
    viewer.container.appendChild(this.layer);
    viewer._frameHooks.push(() => this._updateLabels());
    viewer._frameHooks.push(() => { if (this.bedOn && viewer.bedGrid && viewer.bedGrid.visible) viewer.bedGrid.visible = false; });
    this._bindPick();
    this._bindCutArrows();
  }

  // ---- lifecycle -------------------------------------------------------------------------------------------------
  setActive(on) {
    this.active = !!on;
    this.group.visible = this.active;
    this.layer.style.display = this.active ? '' : 'none';
    this.viewer.setModelHidden(this.active);
    this.viewer.requestRender();
  }

  /** Neutral view of the model used before any cut is applied. */
  setBase(geometry) {
    if (this.base) { this.base.traverse((c) => { if (c.isLineSegments) { c.geometry.dispose(); c.material.dispose(); } }); this.group.remove(this.base); this.base = null; }
    this.baseGeom = geometry || null;
    if (!geometry) { this.bbox = null; this.viewer.requestRender(); return; }
    geometry.computeBoundingBox();
    this.bbox = geometry.boundingBox.clone();
    this.base = new THREE.Mesh(geometry, this.baseMat);
    this._edgeFrame(this.base, 0xcbd5e1);
    this.group.add(this.base);
    this.base.visible = this.parts.length === 0;
    this.viewer.requestRender();
  }

  fit() {
    if (this.base) this.viewer.fitCameraToMesh(this.base);
  }

  // ---- cut plane / preview ---------------------------------------------------------------------------------------
  /** world corners of a quad that covers the model's bounding box on the plane n·p = d (any orientation) */
  _corners(n, d, pad = 0.12) {
    const b = this.bbox; if (!b) return null;
    const N = new THREE.Vector3(n[0], n[1], n[2]).normalize();
    const ref = Math.abs(N.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const U = new THREE.Vector3().crossVectors(ref, N).normalize();
    const V = new THREE.Vector3().crossVectors(N, U);
    const c = b.getCenter(new THREE.Vector3());
    const origin = c.clone().addScaledVector(N, d - c.dot(N)); // bbox centre projected onto the plane
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).sub(origin);
      const pu = p.dot(U), pv = p.dot(V);
      if (pu < u0) u0 = pu; if (pu > u1) u1 = pu; if (pv < v0) v0 = pv; if (pv > v1) v1 = pv;
    }
    const pu = (u1 - u0) * pad, pv = (v1 - v0) * pad;
    return [[u0 - pu, v0 - pv], [u1 + pu, v0 - pv], [u1 + pu, v1 + pv], [u0 - pu, v1 + pv]]
      .map(([a, q]) => origin.clone().addScaledVector(U, a).addScaledVector(V, q));
  }

  _quad(n, d, color, opacity, line = true) {
    const pts = this._corners(n, d); if (!pts) return null;
    const g = new THREE.Group();
    const geo = new THREE.BufferGeometry().setFromPoints([pts[0], pts[1], pts[2], pts[0], pts[2], pts[3]]);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, depthTest: false });   // no depth test: a plane lying exactly on a wall face can never fight with it (that showed as speckles when zoomed in on a real GPU)
    const qm = new THREE.Mesh(geo, mat); qm.renderOrder = 4; g.add(qm);
    if (line) {
      const lg = new THREE.BufferGeometry().setFromPoints([...pts, pts[0]]);
      g.add(new THREE.Line(lg, new THREE.LineBasicMaterial({ color, transparent: true, opacity: Math.min(1, opacity * 4 + 0.35), depthTest: false })));
    }
    g.userData.pts = pts;
    g.userData.anchor = pts[2].clone().lerp(pts[1], 0.5);
    return g;
  }

  /** world-space geometry of a bounded cut: footprint polygon at the base plane and at the top. */
  _plugGeometry(cut) {
    const p = cut.plug;
    const N = new THREE.Vector3(...cut.n).normalize();
    const U = new THREE.Vector3(...p.u), V = new THREE.Vector3(...p.v);
    const at = (a, b, h) => new THREE.Vector3().addScaledVector(U, a).addScaledVector(V, b).addScaledVector(N, h);
    const base = p.hull.map(([a, b]) => at(a, b, cut.d));
    const top = p.hull.map(([a, b]) => {
      let h = p.height;
      if (p.cap) { // the top follows the cap plane (sloped roof): where the line along n meets it
        const q0 = at(a, b, cut.d), cn = p.cap.n, den = cn[0] * N.x + cn[1] * N.y + cn[2] * N.z;
        if (Math.abs(den) > 0.2) h = Math.min(h, (p.cap.d - (cn[0] * q0.x + cn[1] * q0.y + cn[2] * q0.z)) / den);
      }
      return at(a, b, cut.d + h);
    });
    return { base, top, N, U, V };
  }

  _plugObject(cut, color, opacity) {
    const { base, top } = this._plugGeometry(cut);
    const g = new THREE.Group();
    const segs = [];
    for (let i = 0; i < base.length; i++) {
      const j = (i + 1) % base.length;
      segs.push(base[i], base[j], top[i], top[j], base[i], top[i]);
    }
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: Math.min(1, opacity * 4 + 0.25), depthTest: false });
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs), mat));
    // translucent side walls and top: the cutter reads as a solid body, not just a wire box
    const wall = [];
    for (let i = 0; i < base.length; i++) { const j = (i + 1) % base.length; wall.push(base[i], base[j], top[j], base[i], top[j], top[i]); }
    for (let i = 1; i < top.length - 1; i++) wall.push(top[0], top[i], top[i + 1]);
    g.add(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(wall), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: Math.min(0.5, opacity * 1.6), side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
    // translucent base cap
    const tri = [];
    for (let i = 1; i < base.length - 1; i++) tri.push(base[0], base[i], base[i + 1]);
    g.add(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(tri), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
    const c = new THREE.Vector3(); top.forEach((q) => c.add(q)); c.multiplyScalar(1 / top.length);
    g.userData.anchor = c;
    return g;
  }

  _cutObject(cut, color, opacity) {
    return cut.plug ? this._plugObject(cut, color, opacity) : this._quad(cut.n, cut.d, color, opacity);
  }

  _disposeGroup(g) { g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }

  /** The cut the next "apply" will use: {n, d} or {n, d, plug} (null hides it). */
  showPlane(cut) {
    if (this.planeObj) { this.group.remove(this.planeObj); this._disposeGroup(this.planeObj); this.planeObj = null; }
    this._plugCut = cut && cut.plug ? cut : null;   // the footprint can be dragged / scaled in the 3D view
    if (!this._fpBound) { this._fpBound = true; this._bindFootprint(); }
    if (cut && this.bbox) {
      this.planeObj = this._cutObject(cut, 0x22d3ee, 0.16);
      if (this.planeObj) this.group.add(this.planeObj);
    }
    this._planeChip(cut && !cut.plug && this.bbox ? cut : null);
    this._syncOverlays();
    this.viewer.requestRender();
  }

  /** Outlines + chips of the suggested cuts. `activeId` is drawn stronger. */
  showCandidates(list, activeId = null) {
    this.candGroup.children.slice().forEach((c) => { this.candGroup.remove(c); this._disposeGroup(c); });
    this.labels = this.labels.filter((l) => { if (l.kind === 'cand') { l.el.remove(); return false; } return true; });
    if (this.parts.length) { this.viewer.requestRender(); return; }
    for (const c of list || []) {
      const isActive = c.id === activeId;
      const q = this._cutObject(c.cut, new THREE.Color(SPLIT_COLORS[(c.id - 1) % SPLIT_COLORS.length]).getHex(), isActive ? 0.1 : 0.02);
      if (!q) continue;
      if (isActive) this.candGroup.add(q); // only the focused suggestion draws its cutter; the others are just chips (less clutter)
      const el = document.createElement('span');
      el.className = 'split-chip' + (isActive ? ' active' : '') + (c.cut.plug ? ' plug' : '') + ' clickable';
      el.textContent = String(c.id); el.title = I18n.t('splChipSuggestTip');
      el.style.background = SPLIT_COLORS[(c.id - 1) % SPLIT_COLORS.length]; el.style.color = '#0a0d14';
      el.addEventListener('click', (e) => { e.stopPropagation(); this.chipCb?.(c.id); });
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('mouseenter', () => this.hoverCb?.(c.id));
      el.addEventListener('mouseleave', () => this.hoverCb?.(null));
      this.layer.appendChild(el);
      const anchor = q.userData.anchor;
      this.labels.push({ el, kind: 'cand', world: () => anchor });
    }
    this._syncOverlays();
    this.viewer.requestRender();
  }

  /**
   * Colour what a cut would make (clipping planes, no geometry is created). null = off.
   * Plane: two halves. Bounded cut: the part inside the footprint prism against the rest.
   */
  setPreview(cut) {
    for (const m of this.previewMeshes) { this.group.remove(m); m.material.dispose(); }
    this.previewMeshes = [];
    if (this.base) this.base.visible = !cut && this.parts.length === 0;
    if (cut && this.baseGeom && this.parts.length === 0) {
      const mk = (hex, planes, intersection, back = false) => {
        const mat = this.baseMat.clone();
        if (back) { mat.polygonOffset = true; mat.polygonOffsetFactor = 2; mat.polygonOffsetUnits = 2; }   // a cut exactly on a wall face: the second half sits a hair behind, so the two colours do not fight (speckles)
        mat.color = new THREE.Color(hex);
        mat.clippingPlanes = planes;
        mat.clipIntersection = intersection;
        mat.clipShadows = true;
        const mesh = new THREE.Mesh(this.baseGeom, mat);
        this.group.add(mesh);
        return mesh;
      };
      const N = new THREE.Vector3(...cut.n).normalize();
      const eps = 0.02;   // a cut exactly on a wall face: the clip plane sits a hair beside it, so every pixel of that face belongs clearly to one colour (no speckles when zoomed in)
      if (!cut.plug) {
        this.previewMeshes.push(
          mk('#22d3ee', [new THREE.Plane(N.clone().negate(), cut.d + eps)], false),
          mk('#94a3b8', [new THREE.Plane(N.clone(), -(cut.d + eps))], false, true));
      } else {
        const { base, top, U, V } = this._plugGeometry(cut);
        const hull = cut.plug.hull;
        // inward-facing planes: base, top and one per hull edge
        const cp = cut.plug.cap;
        const inward = [new THREE.Plane(N.clone(), -(cut.d + eps)), cp ? new THREE.Plane(new THREE.Vector3(-cp.n[0], -cp.n[1], -cp.n[2]), cp.d) : new THREE.Plane(N.clone().negate(), cut.d + cut.plug.height)];
        let cx = 0, cy = 0; for (const [a, b] of hull) { cx += a; cy += b; } cx /= hull.length; cy /= hull.length;
        for (let i = 0; i < hull.length; i++) {
          const [x0, y0] = hull[i], [x1, y1] = hull[(i + 1) % hull.length];
          let nu = y1 - y0, nv = -(x1 - x0); const l = Math.hypot(nu, nv) || 1; nu /= l; nv /= l;
          if (nu * (cx - x0) + nv * (cy - y0) < 0) { nu = -nu; nv = -nv; }
          const nw = U.clone().multiplyScalar(nu).addScaledVector(V, nv);
          inward.push(new THREE.Plane(nw, -(nu * x0 + nv * y0)));
        }
        // inside the prism: clipped where outside ANY plane (default). Outside: clipped only where inside ALL (intersection mode, flipped normals).
        this.previewMeshes.push(
          mk('#22d3ee', inward.map((p) => p.clone()), false),
          mk('#94a3b8', inward.map((p) => p.clone().negate()), true, true));
        void base; void top;
      }
    }
    this.viewer.requestRender();
  }

  // ---- parts ----------------------------------------------------------------------------------------------------
  /**
   * @param {Array<{positions:Float32Array, indices:Uint32Array}>} parts
   * @param {Array<{n:number[],pos:number[],length:number,radius:number}>} dowels  world position + axis (see split.js)
   */
  setParts(parts, dowels = []) {
    const disposeWithEdges = (m) => { m.traverse((c) => { if (c !== m && c.isLineSegments) { c.geometry.dispose(); c.material.dispose(); } }); m.geometry.dispose(); m.material.dispose(); };
    for (const p of this.parts) { this.partGroup.remove(p.mesh); disposeWithEdges(p.mesh); }
    for (const d of this.dowels) { this.dowelGroup.remove(d.mesh); disposeWithEdges(d.mesh); }
    this.labels = this.labels.filter((l) => { if (l.kind === 'part') { l.el.remove(); return false; } return true; });
    this.parts = []; this.dowels = []; this.selected = null;
    if (!parts || !parts.length) {
      if (this.base) this.base.visible = true;
      this.viewer.requestRender();
      return;
    }
    this.setPreview(null);
    this.showCandidates([], null);
    if (this.base) this.base.visible = false;
    const union = new THREE.Box3();
    parts.forEach((p, i) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      g.setIndex(new THREE.BufferAttribute(p.indices, 1));
      g.computeVertexNormals(); g.computeBoundingBox();
      const mat = new THREE.MeshStandardMaterial({ color: SPLIT_COLORS[i % SPLIT_COLORS.length], roughness: 0.4, metalness: 0.1, flatShading: true, side: THREE.FrontSide });
      const mesh = new THREE.Mesh(g, mat);
      mesh.userData.partIndex = i;
      this._edgeFrame(mesh, SPLIT_COLORS[i % SPLIT_COLORS.length]);
      this.partGroup.add(mesh);
      const c = g.boundingBox.getCenter(new THREE.Vector3());
      union.union(g.boundingBox);
      this.parts.push({ mesh, center: c, box: g.boundingBox.clone() });
      const el = document.createElement('span');
      el.className = 'split-chip part';
      el.style.setProperty('--chip', SPLIT_COLORS[i % SPLIT_COLORS.length]);
      el.textContent = String(i + 1);
      this.layer.appendChild(el);
      this.labels.push({ el, kind: 'part', index: i, world: () => (this.bedOn && this.bedCenters[i] ? this.bedCenters[i].clone() : this.parts[i].mesh.localToWorld(this.parts[i].center.clone())) });
    });
    this.center = union.getCenter(new THREE.Vector3());
    this.span = union.getSize(new THREE.Vector3()).length();
    for (const d of dowels) {
      const w = d.pos;
      const g = new THREE.CylinderGeometry(d.radius, d.radius, d.length, 20);
      // CylinderGeometry runs along Y: turn it onto the cut normal
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...d.n).normalize()));
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5, flatShading: true }));
      const base = new THREE.Vector3(w[0], w[1], w[2]);
      mesh.position.copy(base);
      this._edgeFrame(mesh, 0xf8fafc);
      this.dowelGroup.add(mesh);
      const near = this.parts.map((p, i) => (p.box.clone().expandByScalar(0.6).containsPoint(base) ? i : -1)).filter((i) => i >= 0);
      this.dowels.push({ mesh, base, near });
    }
    this.setExplode(this.explode);
  }

  /** a light frame along the sharp edges of a part (child of the mesh: it follows the explosion) */
  _edgeFrame(mesh, color) {
    const gi = mesh.geometry.index, tris = gi ? gi.count / 3 : mesh.geometry.getAttribute('position').count / 3;
    if (tris > 300000) return;   // dense meshes (indexed or not): EdgesGeometry would need gigabytes
    const eg = new THREE.EdgesGeometry(mesh.geometry, 35);
    const lc = new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.6);
    const ln = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: lc, transparent: true, opacity: 0.75 }));
    ln.raycast = () => {};   // clicks still hit the part itself
    ln.renderOrder = 2; mesh.add(ln);
  }

  /** cut planes / outlines / chips belong to the ASSEMBLED model: while the parts are pulled apart they would float in empty space */
  _syncOverlays() {
    // fade instead of switch: the transparent look and the yellow joint marks melt away over the first 10 % of the slider (no jump at tiny values)
    const k = this.parts.length === 0 ? 0 : this.bedOn ? 1 : Math.max(0, Math.min(1, this.explode / 0.1));   // 0 = assembled, 1 = "apart"
    const hide = k >= 1;
    this._hideOv = hide;
    const hasMarks = this.jointMarks.length > 0;
    const see = hasMarks && !hide;
    this.jointGroup.visible = see;
    if (see) this.jointGroup.traverse((m) => { if (m.material && m.material.opacity != null) { if (m.userData.fo == null) m.userData.fo = m.material.opacity; m.material.opacity = m.userData.fo * (1 - k); m.material.transparent = true; } });
    this.partOpacity = hasMarks ? 0.5 + 0.5 * k : 1;
    const translucent = hasMarks && k < 1;
    this.parts.forEach((q) => { q.mesh.material.transparent = translucent; q.mesh.material.opacity = this.partOpacity; q.mesh.material.depthWrite = !translucent; q.mesh.material.needsUpdate = true; });
    this.partGroup.visible = !this.bedOn; this.dowelGroup.visible = !this.bedOn; this.bedGroup.visible = this.bedOn;
    if (this.planeObj) this.planeObj.visible = !hide && !this.planeChipOff;
    this.candGroup.visible = !hide;
    this.connGroup.visible = !hide;
    this.cutGroup.visible = !hide;
    this.labels.forEach((l) => { if (l.kind === 'cut' || l.kind === 'cand') l.el.style.display = hide ? 'none' : ''; });
    if (this.planeH) this.planeH.el.style.display = (hide || this.planeChipOff) ? 'none' : '';
    this.labels.forEach((l) => { if (l.kind === 'planerot' && (hide || this.planeChipOff)) l.el.style.display = 'none'; });
    this._gizmoVis();
    this.viewer.requestRender();
  }

  /** follow the slider with a short ease instead of jumping */
  easeExplode(target) {
    target = Math.max(0, Math.min(1, target));
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { this.setExplode(target); return; }
    this._tgt = target; cancelAnimationFrame(this._pulse);
    if (this._easing) return;
    this._easing = true;
    const step = () => {
      const cur = this.explode, d = this._tgt - cur;
      if (Math.abs(d) < 0.004) { this._easing = false; this.setExplode(this._tgt); return; }
      this.setExplode(cur + d * 0.3);
      this._ease = requestAnimationFrame(step);
    };
    this._ease = requestAnimationFrame(step);
  }

  /**
   * Print-bed preview. spec = {bx, by, bh, plates, items:[{positions, indices, plate, part (index or -1), color, center:[x,y,z]}]} in scene coordinates
   * (x right, y up, bed depth along -z, plate k shifted by k*(bx+30) in x). null = back to the assembled view.
   */
  showBed(spec) {
    for (const o of [...this.bedGroup.children]) { this.bedGroup.remove(o); this._disposeGroup(o); }
    this.bedMeshes = []; this.bedCenters = [];
    const wasOn = this.bedOn;
    this.bedOn = !!spec;
    if (spec) {
      const { bx, by, bh } = spec;
      this.bedGroup.position.set(-bx / 2, 0, by / 2);   // first plate centred on the world origin like the viewer's own bed
      for (let k = 0; k < spec.plates; k++) {
        const ox = k * (bx + 30);
        const plate = new THREE.Mesh(new THREE.BoxGeometry(bx, 3, by), new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9, metalness: 0 }));
        plate.position.set(ox + bx / 2, -1.6, -by / 2);
        this.bedGroup.add(plate);
        const pts = [];
        for (let x = 0; x <= bx + 1e-6; x += 10) pts.push(ox + x, 0.05, 0, ox + x, 0.05, -by);
        for (let z = 0; z <= by + 1e-6; z += 10) pts.push(ox, 0.05, -z, ox + bx, 0.05, -z);
        const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        this.bedGroup.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x334155 })));
        const edge = [ox, 0.1, 0, ox + bx, 0.1, 0, ox + bx, 0.1, -by, ox, 0.1, -by, ox, 0.1, 0];
        const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(edge, 3));
        this.bedGroup.add(new THREE.Line(eg, new THREE.LineBasicMaterial({ color: 0x38bdf8 })));
      }
      for (const it of spec.items) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(it.positions, 3));
        g.setIndex(new THREE.BufferAttribute(it.indices, 1));
        g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: it.color, roughness: 0.4, metalness: 0.1, flatShading: true, side: THREE.FrontSide }));
        mesh.userData.partIndex = it.part;
        this._edgeFrame(mesh, it.color);
        this.bedGroup.add(mesh);
        if (it.part >= 0) { this.bedMeshes[it.part] = mesh; this.bedCenters[it.part] = new THREE.Vector3(it.center[0] - bx / 2, it.center[1], it.center[2] + by / 2); }
      }
    } else if (this.parts.length === 0 && this.base) this.base.visible = true;
    if (this.viewer.bedGrid) this.viewer.bedGrid.visible = this.bedOn ? false : this.viewer.showBed;   // the plates bring their own grid
    this._syncOverlays();
    this.highlightPart(this.selected ?? -1);
    this.viewer.requestRender();
  }

  /** transparent preview of a part in another orientation (hover in the orientation list). null = remove. */
  showGhost(positions, indices, color, at) {
    if (this.ghost) { this.group.remove(this.ghost); this._disposeGroup(this.ghost); this.ghost = null; }
    if (positions) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));   // own copy: the scaling below must never touch the part's data
      g.setIndex(new THREE.BufferAttribute(indices, 1));
      g.computeVertexNormals();
      g.computeBoundingBox(); const c = g.boundingBox.getCenter(new THREE.Vector3());
      g.translate(-c.x, -c.y, -c.z); g.scale(1.006, 1.006, 1.006); g.translate(c.x, c.y, c.z);   // a hair bigger than the real part: no coincident surfaces
      this.ghost = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false, roughness: 0.4, flatShading: true, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      // contour: the sharp edges of the part as lines, so the shape reads clearly even when it overlaps the real part
      if (indices.length / 3 <= 300000) {
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 25), new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.95 }));
        edges.renderOrder = 6; this.ghost.add(edges);
      }
      this.ghost.position.set(at[0], 0, at[1]);
      this.ghost.renderOrder = 5;
      this.group.add(this.ghost);
    }
    this.viewer.requestRender();
  }


  // ---- applied plane cuts: move them in the 3D view ------------------------------------------------------------------
  onCutEdit(cb) { this.cutCb = cb; }
  onFootprint(cb) { this.footCb = cb; }

  /** Bounded cutter: drag the footprint on its plane to move it, mouse wheel over it to scale it. */
  _bindFootprint() {
    const cv = this.viewer.renderer.domElement, ray = new THREE.Raycaster();
    let drag = null;
    const hitUV = (e) => {
      const c = this._plugCut; if (!c || !this.active) return null;
      const r = cv.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
      const N = new THREE.Vector3(...c.n).normalize(), den = N.dot(ray.ray.direction);
      if (Math.abs(den) < 0.05) return null;
      const t = (c.d - N.dot(ray.ray.origin)) / den; if (t < 0) return null;
      const P = ray.ray.origin.clone().addScaledVector(ray.ray.direction, t);
      return [P.dot(new THREE.Vector3(...c.plug.u)), P.dot(new THREE.Vector3(...c.plug.v))];
    };
    const inside = (uv) => {
      const h = this._plugCut.plug.hull; let in_ = false;
      for (let i = 0, j = h.length - 1; i < h.length; j = i++) {
        if ((h[i][1] > uv[1]) !== (h[j][1] > uv[1]) && uv[0] < ((h[j][0] - h[i][0]) * (uv[1] - h[i][1])) / (h[j][1] - h[i][1]) + h[i][0]) in_ = !in_;
      }
      return in_;
    };
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag || !this._plugCut || this.surfaceOn) return;
      const uv = hitUV(e); if (!uv || !inside(uv)) return;
      e.stopImmediatePropagation(); e.preventDefault();
      drag = { uv0: uv }; cv.setPointerCapture?.(e.pointerId); cv.style.cursor = 'grabbing';
      if (this.viewer.controls) this.viewer.controls.enabled = false;
      this.footCb?.({ phase: 'start' });
    }, true);
    cv.addEventListener('pointermove', (e) => {
      if (drag) {
        e.stopImmediatePropagation();
        const uv = hitUV(e); if (uv) this.footCb?.({ phase: 'move', du: uv[0] - drag.uv0[0], dv: uv[1] - drag.uv0[1] });
        return;
      }
      if (this._plugCut && this.active && !this.gizmoGroup?.visible) { const uv = hitUV(e); const on = !!(uv && inside(uv)); this._overFoot = on; cv.style.cursor = on ? 'move' : ''; } else this._overFoot = false;
    }, true);
    const end = (e) => {
      if (!drag) return;
      drag = null; cv.releasePointerCapture?.(e.pointerId); cv.style.cursor = '';
      if (this.viewer.controls) this.viewer.controls.enabled = true;
      this.footCb?.({ phase: 'end' });
    };
    cv.addEventListener('pointerup', end, true); cv.addEventListener('pointercancel', end, true);
    cv.addEventListener('wheel', (e) => {
      if (!this._plugCut || !this.active) return;
      const uv = hitUV(e); if (!uv || !inside(uv)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      this.footCb?.({ phase: 'scale', f: e.deltaY < 0 ? 1.06 : 1 / 1.06 });
    }, { capture: true, passive: false });
  }
  /** the plane that the next "apply" cuts with has a handle too: drag it along its normal (live), or click the model to put the plane there */
  _planeChip(cut) {
    if (!this.planeH) {
      const el = document.createElement('span');
      el.className = 'split-chip clickable cut-handle plane-handle'; el.innerHTML = MOVE_SVG + '<span></span>'; el.lastChild.textContent = this.planeChipText || '';
      el.title = this.cutTitle || '';
      this.planeH = { i: 'new', pending: true, n: new THREE.Vector3(0, 1, 0), d: 0, sel: true, center: new THREE.Vector3(), el };
      this._bindCutChip(this.planeH, el);
      this.layer.appendChild(el);
      this.labels.push({ el, kind: 'plane', dx: 44, world: () => this.planeH.center });
    }
    const h = this.planeH;
    h.el.hidden = !cut;
    if (!cut) return;
    h.el.lastChild.textContent = this.planeChipText || '';
    h.n.set(cut.n[0], cut.n[1], cut.n[2]).normalize(); h.d = cut.d;
    const c = this.bbox.getCenter(new THREE.Vector3());
    h.center.copy(c).addScaledVector(h.n, cut.d - c.dot(h.n));
    if (cut.pivot) h.center.set(cut.pivot[0], cut.pivot[1], cut.pivot[2]);   // the plane turns around this point: the move handle sits on it
  }

  onPlaneClick(cb) { this.planeClickCb = cb; }
  /** the move chip reads out the position ("20.5 mm · Mitte") */
  setPlaneChipLabel(t) { this.planeChipText = t; if (this.planeH) this.planeH.el.lastChild.textContent = t; }
  /** brief flash of the plane: "this is what you move" */
  pulsePlane() {
    const o = this.planeObj; if (!o) return;
    o.traverse((m) => { if (m.material && m.material.opacity != null && !m.userData.o0) m.userData.o0 = m.material.opacity; });
    let k = 0; const tick = () => { k++; const on = k % 2 === 1; o.traverse((m) => { if (m.userData.o0) m.material.opacity = on ? Math.min(0.7, m.userData.o0 * 4) : m.userData.o0; }); this.viewer.requestRender(); if (k < 6) setTimeout(tick, 220); };
    tick();
  }
  // ---- rotate handles on the plane that will be applied ----------------------------------------------------------------
  onPlaneRot(cb) { this.rotCb = cb; }

  /**
   * Slicer-style gizmo on the plane that will be applied: two rotation rings with a degree scale (tu blue, tv green),
   * a round grip on each ring and two arrows along the plane normal (move). g = {pivot, n, e, u, v, tu, tv, snaps} or null.
   * Everything is picked in screen space (ring polyline / arrow segment), so it works from any viewing angle.
   */
  setPlaneRot(g) {
    this.gz = g || null;
    if (!this.gizmoGroup) { this.gizmoGroup = new THREE.Group(); this.gizmoGroup.renderOrder = 900; this.group.add(this.gizmoGroup); this._bindGizmo(); }
    const grp = this.gizmoGroup;
    grp.children.slice().forEach((c) => { grp.remove(c); this._disposeGroup(c); });
    if (!this.rotH) {
      this.rotH = ['a', 'b'].map((key) => {
        const el = document.createElement('span');
        el.className = 'split-chip rot-handle'; el.hidden = true; el.style.pointerEvents = 'none';   // read-out while turning
        const h = { key, el, pos: new THREE.Vector3() };
        this.layer.appendChild(el);
        this.labels.push({ el, kind: 'planerot', dx: 30, world: () => h.pos });
        return h;
      });
    }
    if (!g || !this.bbox) { this.rotH.forEach((h) => { h.el.hidden = true; }); this._gizmoVis(); this.viewer.requestRender(); return; }
    const V3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
    const piv = V3(g.pivot), n = V3(g.n), e1 = V3(g.e1), e2 = V3(g.e2);   // n = plane normal, e1/e2 = the two in-plane axes the rings turn about
    const R = this.bbox.getSize(new THREE.Vector3()).length() * 0.5;
    const rings = [
      { key: 'a', b1: n, b2: e2.clone().negate(), ax: e1.clone(), deg: g.key === 'a' ? g.delta : 0, off: 0, color: 0x60a5fa },     // turns about e1
      { key: 'b', b1: n, b2: e1.clone(), ax: e2.clone(), deg: g.key === 'b' ? g.delta : 0, off: 180, color: 0x4ade80 },           // turns about e2; grip on the far side
    ];
    this.gz.R = R; this.gz.rings = rings; this.gz.piv = piv; this.gz.nv = n;
    const bg = this.viewer.scene.background, lum = bg && bg.isColor ? 0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b : 0.2;
    const ink = lum > 0.5 ? 0x1e293b : 0xf8fafc;   // scale ink follows the viewer background
    const mk = (m) => { m.renderOrder = 900; m.frustumCulled = false; return m; };
    for (const r of rings) {
      const at = (deg) => piv.clone().addScaledVector(r.b1, R * Math.cos(deg * Math.PI / 180)).addScaledVector(r.b2, R * Math.sin(deg * Math.PI / 180));
      r.at = at;
      // ring (thin tube) + scale: a tick every 5 degrees, longer every 15, longest at 45/90; the usable half (-90..90) is bright
      const hov = this._gzHover === r.key;
      const act = hov || g.key === r.key;   // a ring is loud only while it is hovered or turned: the arrow is the main handle
      const tor = new THREE.TorusGeometry(R, R * (hov ? 0.016 : 0.009), 6, 120);
      tor.applyMatrix4(new THREE.Matrix4().makeBasis(r.b1, r.b2, r.ax));
      tor.translate(piv.x, piv.y, piv.z);
      grp.add(mk(new THREE.Mesh(tor, new THREE.MeshBasicMaterial({ color: r.color, depthTest: false, transparent: true, opacity: act ? 1 : 0.38 }))));
      const hi = [], lo = [];
      for (let d = -180; d < 180; d += 5) {
        const long = d % 45 === 0 ? 0.075 : d % 15 === 0 ? 0.05 : 0.025;
        const p0 = at(d), dir = p0.clone().sub(piv).normalize();
        const seg = [p0, p0.clone().addScaledVector(dir, R * long)];
        hi.push(...seg);
      }
      const lineMat = (c, o) => new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o, depthTest: false });
      grp.add(mk(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(hi), lineMat(ink, act ? 0.95 : 0.3))));
      grp.add(mk(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lo), lineMat(ink, 0.3))));
      // zero mark (a short bar through the ring) so the neutral position is easy to find
      grp.add(mk(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([at(0).addScaledVector(r.b1, -R * 0.1), at(0).addScaledVector(r.b1, R * 0.1)]), lineMat(ink, act ? 1 : 0.4))));
      // grip
      const snapped = !!g.snapped && g.key === r.key;
      if (snapped) grp.add(mk(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([at(r.deg + r.off), at(r.deg + r.off).addScaledVector(at(r.deg + r.off).sub(piv).normalize(), R * 0.14)]), new THREE.LineBasicMaterial({ color: r.color, depthTest: false }))));
      const grip = new THREE.Mesh(new THREE.SphereGeometry(R * (hov ? 0.045 : 0.035), 16, 12), new THREE.MeshBasicMaterial({ color: snapped ? 0xffffff : r.color, depthTest: false }));
      grip.position.copy(at(r.deg + r.off)); grp.add(mk(grip));
      const rim = new THREE.Mesh(new THREE.SphereGeometry(R * 0.046, 16, 12), new THREE.MeshBasicMaterial({ color: 0x0a0d14, depthTest: false, transparent: true, opacity: 0.55 }));
      rim.position.copy(grip.position); grp.add(mk(rim)); rim.renderOrder = 899;
      const hh = this.rotH.find((x) => x.key === r.key);
      hh.pos.copy(grip.position); hh.el.hidden = g.key !== r.key; hh.el.classList.toggle('snap', snapped);
      hh.el.innerHTML = ROT_SVG + '<span></span>'; hh.el.lastChild.textContent = (r.deg > 0.05 ? '+' : '') + Math.round(r.deg * 10) / 10 + '\u00b0';
    }
    // move: a grab disc on the plane + two fat arrows along the normal (both ways); hovering lights them up
    const mh = this._gzHover === 'move', mcol = mh ? 0x67e8f9 : 0x22d3ee;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(R * (mh ? 0.085 : 0.07), 32), new THREE.MeshBasicMaterial({ color: mcol, depthTest: false, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n); disc.position.copy(piv); grp.add(mk(disc));
    this.gz.disc = piv.clone();
    const L = Math.max(5, this.bbox.getSize(new THREE.Vector3()).length() * 0.185);
    this._arrowPair(grp, piv, n, L, mh ? 0x67e8f9 : 0x22d3ee);
    this.gz.arrows = [1, -1].map((sgn) => ({ a: piv.clone(), b: piv.clone().addScaledVector(n, sgn * L) }));
    this._gizmoVis();
    this.viewer.requestRender();
  }

  _gizmoVis() {
    const on = !!this.gz && !this._hideOv && !this.planeChipOff;
    if (this.gizmoGroup) this.gizmoGroup.visible = on;
    if (!on && this.planeH && this.gz) { /* the old chip stays as the position read-out */ }
  }

  _bindGizmo() {
    const cv = this.viewer.renderer.domElement, ray = new THREE.Raycaster();
    let drag = null;
    const rect = () => cv.getBoundingClientRect();
    const scr = (p, r) => { const q = p.clone().project(this.viewer.camera); return [((q.x + 1) / 2) * r.width, ((1 - q.y) / 2) * r.height]; };
    const ndc = (e) => { const r = rect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); };
    const segDist = (px, py, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
      return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
    };
    /** what is under the mouse: the grip, an arrow or a ring (grip first) */
    const pick = (e) => {
      const g = this.gz; if (!g || !g.rings || !this.gizmoGroup?.visible || !this.active) return null;
      const r = rect(), px = e.clientX - r.left, py = e.clientY - r.top;
      let best = null;
      const take = (kind, key, dist, lim, extra) => { if (dist <= lim && (!best || dist < best.dist)) best = { kind, key, dist, ...extra }; };
      for (const ring of g.rings) { const gp = scr(ring.at(ring.deg + ring.off), r); take('ring', ring.key, Math.hypot(px - gp[0], py - gp[1]), 16, { grip: true }); }
      g.arrows.forEach((ar, i) => take('move', 'move', segDist(px, py, scr(ar.a, r), scr(ar.b, r)), 16, { i }));
      { const dp = scr(g.disc, r); take('move', 'move', Math.hypot(px - dp[0], py - dp[1]), 18, { i: -1 }); }
      if (best) return best;
      for (const ring of g.rings) {
        const pts = []; for (let d = -180; d < 180; d += 6) pts.push(scr(ring.at(d), r));
        let m = 1e9; for (let i = 0; i < pts.length; i++) m = Math.min(m, segDist(px, py, pts[i], pts[(i + 1) % pts.length]));
        take('ring', ring.key, m, 9, {});
      }
      return best;
    };
    // angle of the mouse on a ring: the mouse ray meets the ring plane
    const ringAngle = (e, ring) => {
      ray.setFromCamera(ndc(e), this.viewer.camera);
      const nrm = ring.ax.clone().normalize(), den = nrm.dot(ray.ray.direction);
      if (Math.abs(den) < 0.06) return null;   // ring seen edge-on: no stable angle
      const t = nrm.dot(this.gz.piv.clone().sub(ray.ray.origin)) / den;
      const P = ray.ray.origin.clone().addScaledVector(ray.ray.direction, t).sub(this.gz.piv);
      return Math.atan2(P.dot(ring.b2), P.dot(ring.b1)) * 180 / Math.PI;
    };
    const lineT = (e, piv) => {   // parameter along the normal line through the pivot that is closest to the mouse ray
      ray.setFromCamera(ndc(e), this.viewer.camera);
      const n = this.gz.nv, D = ray.ray.direction, w0 = piv.clone().sub(ray.ray.origin);
      const b = n.dot(D), dd = n.dot(w0), ee = D.dot(w0), den = 1 - b * b;
      if (Math.abs(den) < 1e-3) return null;
      return (b * ee - dd) / den;
    };
    // touch: a finger that lands on a handle must not become a page scroll (the browser would cancel the drag halfway)
    cv.addEventListener('touchstart', (e) => { if (e.touches.length === 1 && (drag || pick(e.touches[0])) && e.cancelable) e.preventDefault(); }, { passive: false, capture: true });
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag) return;
      const hit = pick(e); if (!hit) return;
      e.stopImmediatePropagation(); e.preventDefault();
      const ring = hit.kind === 'ring' ? this.gz.rings.find((q) => q.key === hit.key) : null;
      drag = { kind: hit.kind, ring, piv: this.gz.piv.clone(), t0: hit.kind === 'move' ? lineT(e, this.gz.piv) : null, d0: this.planeH ? this.planeH.d : 0, a0: ring ? ringAngle(e, ring) : null, deg0: ring ? ring.deg : 0, grip: hit.grip };
      cv.setPointerCapture?.(e.pointerId);
      if (this.viewer.controls) this.viewer.controls.enabled = false;
      cv.style.cursor = 'grabbing';
      if (hit.kind === 'ring') this.rotCb?.({ phase: 'start', key: hit.key });
    }, true);
    cv.addEventListener('pointermove', (e) => {
      if (!drag) {
        if (this.gz?.rings && this.gizmoGroup?.visible && !this.connOn && !this.surfaceOn) {
          const h = pick(e); cv.style.cursor = h ? (h.kind === 'move' ? 'ns-resize' : 'grab') : '';
          const k = h ? h.key : null;
          if (k !== (this._gzHover || null)) { this._gzHover = k; this.setPlaneRot(this.gz); }
        }
        return;
      }
      e.stopImmediatePropagation();
      if (drag.kind === 'ring') {
        const a = ringAngle(e, drag.ring); if (a == null) return;
        // relative to where the ring was grabbed, so the grip never jumps
        let dl = a - drag.a0; if (dl > 180) dl -= 360; if (dl < -180) dl += 360;
        this.rotCb?.({ phase: 'move', key: drag.ring.key, delta: dl });
      } else {
        const t = lineT(e, drag.piv); if (t == null || drag.t0 == null) return;
        const [lo, hi] = this._cutRange(this.gz.nv);
        let nd = Math.min(hi, Math.max(lo, drag.d0 + (t - drag.t0)));
        nd = Math.abs(nd - this.gz.centre) < 1.5 ? this.gz.centre : Math.round(nd * 2) / 2;   // magnet at the model centre, else 0.5 mm steps
        if (this.planeH) this.planeH.d = nd;
        this.cutCb?.({ phase: 'move', i: 'new', d: nd });
      }
    }, true);
    const end = (e) => {
      if (!drag) return;
      drag = null; cv.releasePointerCapture?.(e.pointerId);
      if (this.viewer.controls) this.viewer.controls.enabled = true;
      cv.style.cursor = '';
      this.rotCb?.({ phase: 'end' });
      this._dragEndAt = performance.now();
    };
    cv.addEventListener('pointerup', end, true); cv.addEventListener('pointercancel', end, true);
  }

  setPlaneChipOff(off) { this.planeChipOff = !!off; this._syncOverlays(); }


  /** list = [{i, n, d}] plane cuts (bounded cuts are not movable); selI = highlighted one. Empty list / no parts = nothing shown. */
  setCutHandles(list, selI = null) {
    for (const h of this.cutHandles) { this.cutGroup.remove(h.obj); this._disposeGroup(h.obj); h.el.remove(); }
    this.cutHandles = [];
    this.labels = this.labels.filter((l) => l.kind !== 'cut');
    if (!this.parts.length || !this.bbox) { this.viewer.requestRender(); return; }
    for (const c of list || []) {
      const h = { i: c.i, n: new THREE.Vector3(...c.n).normalize(), d: c.d, sel: c.i === selI, obj: null, el: null, center: new THREE.Vector3() };
      this._cutPlace(h, c.d);
      const el = document.createElement('span');
      el.className = 'split-chip clickable cut-handle' + (h.sel ? ' active' : '');
      const ic = document.createElement('span'); ic.className = 'cut-dir'; ic.innerHTML = MOVE_SVG; const ax = I18n.t('splDirAxis' + (Math.abs(h.n.x) >= Math.abs(h.n.y) && Math.abs(h.n.x) >= Math.abs(h.n.z) ? 0 : Math.abs(h.n.y) >= Math.abs(h.n.z) ? 1 : 2)), tilted = Math.max(Math.abs(h.n.x), Math.abs(h.n.y), Math.abs(h.n.z)) < 0.999;   // same letters as the axis tabs (Breite X, Höhe Z, Tiefe Y)
      const al = document.createElement('span'); al.className = 'cut-axis'; al.textContent = (tilted ? '~' : '') + ax;
      el.append(ic, (this.cutPrefix || '') + String(c.i + 1), al);
      el.title = this.cutTitle || '';
      this._bindCutChip(h, el);
      this.layer.appendChild(el);
      h.el = el;
      this.labels.push({ el, kind: 'cut', world: () => h.center, dir: () => h, icon: ic });
      this.cutHandles.push(h);
    }
    this._syncOverlays(); this.viewer.requestRender();
  }

  /** two slim arrows along n through c (move direction); a thin dark rim keeps them readable on light and orange; no part of the shaft shows inside a head */
  _arrowPair(grp, c, n, L, col) {
    const mk = (geo, color, order) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true })); m.renderOrder = order; return m; };   // transparent = drawn after the see-through parts, stays bright
    const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion().setFromUnitVectors(up, n);
    const headH = L * 0.4, headR = L * 0.15, shaftL = 2 * (L - headH);
    for (const [r, color, order] of [[L * 0.026, 0x0f172a, 8], [L * 0.018, col, 9]]) {
      const sh = mk(new THREE.CylinderGeometry(r, r, shaftL, 10), color, order); sh.quaternion.copy(q); sh.position.copy(c); grp.add(sh);
    }
    for (const sg of [1, -1]) {
      const dir = n.clone().multiplyScalar(sg), pos = c.clone().addScaledVector(n, sg * (L - headH / 2));
      for (const [k, color, order] of [[1.07, 0x0f172a, 8], [1, col, 9]]) {
        const cone = mk(new THREE.ConeGeometry(headR * k, headH * k, 20), color, order);
        cone.quaternion.setFromUnitVectors(up, dir); cone.position.copy(pos); grp.add(cone);
      }
    }
  }

  _cutPlace(h, d) {
    if (h.obj) { this.cutGroup.remove(h.obj); this._disposeGroup(h.obj); }
    h.d = d;
    h.obj = this._quad(h.n.toArray(), d, h.sel ? 0xfb923c : 0xffffff, h.sel ? 0.18 : 0.07);
    const c = this.bbox.getCenter(new THREE.Vector3());
    h.center.copy(c).addScaledVector(h.n, d - c.dot(h.n));
    if (h.obj) {
      const L = Math.max(5, this.bbox.getSize(new THREE.Vector3()).length() * 0.185), col = h.sel ? 0xf97316 : 0xfbbf24;
      this._arrowPair(h.obj, h.center, h.n, L, col);
      h.dirLen = L;
      this.cutGroup.add(h.obj);
    }
  }

  /** allowed offsets along n: the extent of the model bounding box */
  _cutRange(n) {
    const b = this.bbox; let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 8; i++) { const v = new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).dot(n); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return [lo + 0.3, hi - 0.3];
  }

  _bindCutChip(h, el) {
    el.style.touchAction = 'none';   // dragging the chip on a touch screen must not scroll the page
    el.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; e.stopPropagation(); e.preventDefault(); this._cutDragStart(h, e); });
  }

  /** drag a cut along its normal (from the chip or from its arrows); a click without moving only selects it */
  _cutDragStart(h, e) {
    const cv = this.viewer.renderer.domElement, ray = new THREE.Raycaster();
    const st = { x: e.clientX, y: e.clientY, moved: false };
    if (this.viewer.controls) this.viewer.controls.enabled = false;
    if (h.pending) cv.style.cursor = 'grabbing';
    const mv = (ev) => {
      if (!st.moved && Math.hypot(ev.clientX - st.x, ev.clientY - st.y) < 4) return;
      st.moved = true;
      if (!h.pending) { if (!st.blocked) { st.blocked = true; this.cutCb?.({ phase: 'blocked', i: h.i }); } return; }   // an applied cut is read-only in the view: changing it starts with "Bearbeiten"
      const r = cv.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
      // the point of the line (through the plane centre, along n) that is closest to the mouse ray
      const D = ray.ray.direction, w0 = h.center.clone().sub(ray.ray.origin);
      const b = h.n.dot(D), dd = h.n.dot(w0), ee = D.dot(w0), den = 1 - b * b;
      if (Math.abs(den) < 1e-3) return;   // looking along the plane normal: no stable drag
      const t = (b * ee - dd) / den;
      const [lo, hi] = this._cutRange(h.n);
      const nd = Math.min(hi, Math.max(lo, h.d + t));
      if (h.pending) h.d = nd; else this._cutPlace(h, nd);
      this.cutCb?.({ phase: 'move', i: h.i, d: nd });
      this.viewer.requestRender();
    };
    const end = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      if (this.viewer.controls) this.viewer.controls.enabled = true;
      cv.style.cursor = '';
      if (h.pending) return;   // the plane was moved live; applying is the user's next click
      if (!st.moved) this.cutCb?.({ phase: 'select', i: h.i });
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  }

  /** the arrows of a cut are handles too: press on one and drag (picked in screen space, works from any angle) */
  _bindCutArrows() {
    const cv = this.viewer.renderer.domElement;
    const scr = (p, r) => { const q = p.clone().project(this.viewer.camera); return [((q.x + 1) / 2) * r.width, ((1 - q.y) / 2) * r.height]; };
    const segDist = (px, py, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
      return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
    };
    const under = (e) => {
      if (!this.active || this._hideOv || this.connOn || !this.cutHandles.length) return null;
      const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      let best = null;
      for (const h of this.cutHandles) {
        const L = h.dirLen || 5, d = segDist(px, py, scr(h.center.clone().addScaledVector(h.n, -L), r), scr(h.center.clone().addScaledVector(h.n, L), r));
        if (d <= 12 && (!best || d < best.d)) best = { h, d };
      }
      return best && best.h;
    };
    cv.addEventListener('touchstart', (e) => { if (e.touches.length === 1 && under(e.touches[0]) && e.cancelable) e.preventDefault(); }, { passive: false, capture: true });
    let hov = false;
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const h = under(e); if (!h) return;
      e.stopImmediatePropagation(); e.preventDefault();
      this._cutDragStart(h, e);
    }, true);
    cv.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      const on = !!under(e);
      if (on !== hov) { hov = on; cv.style.cursor = on ? 'pointer' : ''; }
    });
  }

  /** planned connectors (automatic mode) shown through the half-transparent parts: [{pos, n, radius, length}] */
  setJointMarks(list) {
    for (const o of [...this.jointGroup.children]) { this.jointGroup.remove(o); o.geometry?.dispose(); o.material?.dispose(); }
    this.jointMarks = (list || []).filter((j) => j.pos || j.rings || ((j.kind === 'zink' || j.kind === 'ecke') && (j.gap || j.notchMesh)));
    for (const j of (list || []).filter((q) => (q.kind === 'zink' || q.kind === 'ecke') && (q.gap || q.notchMesh))) {   // Zinkung: the free room around the tails (clearance), cyan, true size
      for (const [m, col, op, ro] of [[j.gap, 0x00e5ff, 0.32, 6], [j.notchMesh, 0x00e5ff, 0.7, 8]]) {   // gap and relief notch: both cyan; the notch is denser and drawn on top, so the gap does not hide it
        if (!m) continue;
        const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.BufferAttribute(m.p, 3)); gg.setIndex(new THREE.BufferAttribute(m.i, 1));
        const gm = new THREE.Mesh(gg, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: op, depthTest: false, side: THREE.DoubleSide })); gm.renderOrder = ro; this.jointGroup.add(gm);
        const eg = new THREE.EdgesGeometry(gg, 20), ep = eg.attributes.position.array, dv = j.dir || [0, 0, 0], keepE = [];
        for (let k = 0; k < ep.length; k += 6) {   // edges inside the end caps (across the slide direction) are dropped, only the long edges stay
          const t0 = ep[k] * dv[0] + ep[k + 1] * dv[1] + ep[k + 2] * dv[2], t1 = ep[k + 3] * dv[0] + ep[k + 4] * dv[1] + ep[k + 5] * dv[2];
          if (Math.abs(t0 - t1) > 1e-3) keepE.push(ep[k], ep[k + 1], ep[k + 2], ep[k + 3], ep[k + 4], ep[k + 5]);
        }
        const eg2 = new THREE.BufferGeometry(); eg2.setAttribute('position', new THREE.Float32BufferAttribute(keepE, 3)); eg.dispose();
        const ge = new THREE.LineSegments(eg2, new THREE.LineBasicMaterial({ color: col, depthTest: false })); ge.renderOrder = ro; this.jointGroup.add(ge);
      }
    }
    for (const j of this.jointMarks) {
      for (const ring of j.rings || []) {   // tongue / lap: outline of the joined section
        const lg = new THREE.BufferGeometry().setFromPoints([...ring, ring[0]].map((q) => new THREE.Vector3(q[0], q[1], q[2])));
        const ln = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false })); ln.renderOrder = 6;
        this.jointGroup.add(ln);
      }
    }
    for (const j of this.jointMarks.filter((q) => q.pos)) {
      const N = new THREE.Vector3(...j.n).normalize(), Q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), N);
      const place = (o, y = 0) => { o.applyQuaternion(Q); o.position.set(j.pos[0] + N.x * y, j.pos[1] + N.y * y, j.pos[2] + N.z * y); o.renderOrder = 6; this.jointGroup.add(o); return o; };
      if (j.kind === 'insert' || j.kind === 'insertPocket') {
        // heat-set insert: an open tube (pocket wall + bore), amber, so it reads as a hole and not as a solid pin
        const L = Math.max(j.length, 1), bore = Math.max(0.8, (j.thread || 3) / 2);
        const sg = j.side === 'low' ? -1 : 1, gap = Math.min(Math.max(0, j.gap || 0), L - 0.5);   // seam end lies at -sg*L/2, the pocket floor at +sg*L/2
        if (j.kind === 'insert') {
          // free room, cyan: under the insert (gap) and in the bore beyond the screw tip; the screw itself is a light shaft
          const air = (len, rad, yc) => { if (len < 0.05) return; place(new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, len, 24), new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.85, depthTest: false })), yc); };
          if (gap > 0.05) air(gap, j.radius, sg * (L / 2 - gap / 2));
          if (j.engage > 0 && j.engage < L - gap) {
            const t0 = j.engage, t1 = L - gap;   // screw tip .. insert end: bore air
            air(t1 - t0, bore, sg * (-L / 2 + (t0 + t1) / 2));
            place(new THREE.Mesh(new THREE.CylinderGeometry(bore * 0.9, bore * 0.9, t0, 16), new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.8, depthTest: false })), sg * (-L / 2 + t0 / 2));
          }
        }
        const mat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.55, depthTest: false, side: THREE.DoubleSide });
        place(new THREE.Mesh(new THREE.CylinderGeometry(j.radius, j.radius, L, 28, 1, true), mat));
        place(new THREE.Mesh(new THREE.CylinderGeometry(bore, bore, L, 20, 1, true), mat.clone()));
        for (const sgn of [-1, 1]) for (const rad of [bore, j.radius]) {
          const pts = []; for (let i = 0; i < 28; i++) { const a = i / 28 * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * rad, sgn * L / 2, Math.sin(a) * rad)); }
          place(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false })));
        }
      } else if (j.kind === 'insertScrew') {
        // screw channel: thin, light, clearly lighter than the pocket
        const m = place(new THREE.Mesh(new THREE.CylinderGeometry(j.radius, j.radius, Math.max(j.length, 1), 20, 1, true), new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.5, depthTest: false, side: THREE.DoubleSide })));
        m.userData.screw = true;
      } else {
        const g = new THREE.CylinderGeometry(j.radius, j.radius, Math.max(j.length, 1), 24);
        place(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.9, depthTest: false })));
        if (j.air > 0.05) {   // free room behind the end of the peg / dowel: cyan, like the socket outline of manual connectors
          const Lh = Math.max(j.length, 1) / 2;
          for (const sd of j.airDir ? [j.airDir] : [-1, 1]) {
            const am = new THREE.Mesh(new THREE.CylinderGeometry(j.sockR || j.radius, j.sockR || j.radius, j.air, 24), new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.85, depthTest: false }));
            place(am, sd * (Lh + j.air / 2));
          }
        }
      }
    }
    this._syncOverlays(); this.viewer.requestRender();
  }

  /** Warnings of the connectors right where they happen: a red "!" chip at the place; the text opens on hover or click. list = [{pos:[x,y,z], texts:[string]}] */
  onWarnPick(cb) { this.warnCb = cb; }
  setWarnMarks(list) {
    this.labels = this.labels.filter((l) => { if (l.kind === 'warn') { l.el.remove(); return false; } return true; });
    if (!this._warnDoc) { this._warnDoc = true; document.addEventListener('pointerdown', () => this.layer.querySelectorAll('.split-chip.warn.open').forEach((x) => x.classList.remove('open'))); }   // a click anywhere else closes the text
    for (const w of list || []) {
      if (!w.pos || !w.texts?.length) continue;
      const el = document.createElement('span');
      el.className = 'split-chip warn clickable'; el.setAttribute('role', 'button'); el.tabIndex = 0;
      el.setAttribute('aria-label', w.texts.join(' '));
      const mark = document.createElement('b'); mark.textContent = '!'; el.appendChild(mark);
      const tip = document.createElement('span'); tip.className = 'warn-txt';
      w.texts.forEach((t) => { const d = document.createElement('span'); d.textContent = t; tip.appendChild(d); });
      el.appendChild(tip);
      const toggle = (e) => { e.stopPropagation(); const open = !el.classList.contains('open'); this.layer.querySelectorAll('.split-chip.warn.open').forEach((x) => x.classList.remove('open')); el.classList.toggle('open', open); if (open) this.warnCb?.(w); };
      el.addEventListener('click', toggle);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); } });
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.layer.appendChild(el);
      const pos = new THREE.Vector3(w.pos[0], w.pos[1], w.pos[2]);
      this.labels.push({ el, kind: 'warn', dx: w.dx || 0, world: () => pos });
    }
    this._syncOverlays(); this.viewer.requestRender();
  }

  /** step change: the parts start a little apart and slide together (ease-out), then rest at `to` (the export slider value, else 0) */
  assemble(from = 0.5, to = 0, ms = 560) {
    if (!this.parts.length) return;
    cancelAnimationFrame(this._pulse); cancelAnimationFrame(this._ease); this._easing = false;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { this.setExplode(to); return; }
    from = Math.max(from, to);
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms), e = 1 - (1 - k) ** 3;
      this.setExplode(from + (to - from) * e);
      if (k < 1) this._pulse = requestAnimationFrame(step); else this.setExplode(to);
    };
    this._pulse = requestAnimationFrame(step);
  }

  /** short animation: the parts move apart and back, so a fresh cut is visible */
  pulseExplode(peak = 0.55, ms = 1100) {
    if (!this.parts.length) return;
    cancelAnimationFrame(this._pulse); cancelAnimationFrame(this._ease); this._easing = false;
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      this.setExplode(peak * Math.sin(Math.PI * k));
      if (k < 1) this._pulse = requestAnimationFrame(step); else this.setExplode(0);
    };
    this._pulse = requestAnimationFrame(step);
  }

  setExplode(f) {
    this.explode = Math.max(0, Math.min(1, f));
    this._syncOverlays();
    if (!this.parts.length) return;
    // proportional explosion from the common centre: at full the parts sit about 2x as far apart as their centres (clearly separate, not just a gap)
    const offs = this.parts.map((p) => p.center.clone().sub(this.center).multiplyScalar(this.explode * 2.2));
    // never push a part below the bed: lift everything so the lowest part stays where it is
    const minY = Math.min(...offs.map((o) => o.y));
    offs.forEach((o) => { o.y -= minY; });
    this.parts.forEach((p, i) => p.mesh.position.copy(offs[i]));
    for (const d of this.dowels) {
      const o = new THREE.Vector3();
      d.near.forEach((i) => o.add(offs[i]));
      if (d.near.length) o.multiplyScalar(1 / d.near.length);
      d.mesh.position.copy(d.base).add(o);
    }
    this._frameExploded();
    this.viewer.requestRender();
  }

  /** the exploded parts must stay in the picture: the camera backs off (same direction) and follows the middle of the parts; back to the start view at 0 */
  _frameExploded() {
    const cam = this.viewer.camera, ctl = this.viewer.controls;
    if (!cam || !ctl || this.bedOn || !this.parts.length) return;
    const box = new THREE.Box3(), base = new THREE.Box3();
    for (const q of this.parts) {
      q.mesh.updateWorldMatrix(true, false);
      const b = new THREE.Box3().setFromObject(q.mesh); box.union(b);
      base.union(b.clone().translate(q.mesh.position.clone().negate()));
    }
    if (box.isEmpty()) return;
    if (this.explode <= 0.001) {
      if (this._cam0) {
        const dir = cam.position.clone().sub(ctl.target).normalize();
        ctl.target.copy(this._cam0.target); cam.position.copy(ctl.target).addScaledVector(dir, this._cam0.dist); ctl.update();
        this._cam0 = null;
      }
      return;
    }
    if (!this._cam0) this._cam0 = { target: ctl.target.clone(), dist: cam.position.distanceTo(ctl.target) };
    const c = box.getCenter(new THREE.Vector3()), c0 = base.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2, r0 = base.getSize(new THREE.Vector3()).length() / 2 || 1;
    const dir = cam.position.clone().sub(ctl.target).normalize();
    ctl.target.copy(this._cam0.target).add(c.sub(c0));
    cam.position.copy(ctl.target).addScaledVector(dir, this._cam0.dist * Math.max(1, r / r0) * 1.08);
    ctl.update();
  }

  highlightPart(idx) {
    this.selected = idx;
    this.parts.forEach((p, i) => {
      p.mesh.material.emissive = new THREE.Color(i === idx ? 0x334155 : 0x000000);
      p.mesh.material.opacity = this.partOpacity;
    });
    this.bedMeshes.forEach((m, i) => { if (m) m.material.emissive = new THREE.Color(i === idx ? 0x334155 : 0x000000); });
    this.labels.forEach((l) => l.kind === 'part' && l.el.classList.toggle('active', l.index === idx));
    this.viewer.requestRender();
  }

  onPick(cb) { this.pickCb = cb; }
  onChip(cb) { this.chipCb = cb; }
  onHover(cb) { this.hoverCb = cb; }

  /**
   * Colour the model by what was detected: every suggestion gets its colour (the same as its number chip) on the vertices of its region.
   * Bigger regions are painted first so a small part (chimney) stays visible on top of the body. `focusId` keeps one suggestion strong
   * and dims the others. null/[] = plain neutral model.
   */
  setRegionColors(list, focusId = null) {
    const g = this.baseGeom; if (!g || !this.base) return;
    const key = `${g.uuid}|${list ? list.map((c) => c.id + ':' + c.cut.d.toFixed(2)).join(',') : ''}|${focusId}`;
    if (key === this._colorKey) return;
    this._colorKey = key;
    const pos = g.getAttribute('position');
    if (!list || !list.length) { this.baseMat.vertexColors = false; this.baseMat.color.set(0x8fa3b8); this.baseMat.needsUpdate = true; this.viewer.requestRender(); return; }
    const n = pos.count;
    let col = g.getAttribute('color');
    if (!col || col.count !== n) { col = new THREE.BufferAttribute(new Float32Array(n * 3), 3); g.setAttribute('color', col); }
    const neutral = new THREE.Color(0x8fa3b8);
    const arr = col.array;
    // the rest of the model (body) gets its own colour, the next one after the detected parts
    const nParts = list.filter((q) => q.cut && q.cut.plug).length;
    const rest = new THREE.Color(nParts ? SPLIT_COLORS[nParts % SPLIT_COLORS.length] : 0x8fa3b8);
    for (let i = 0; i < n; i++) { arr[i * 3] = rest.r; arr[i * 3 + 1] = rest.g; arr[i * 3 + 2] = rest.b; }
    // only real parts are painted (bounded pieces); plane suggestions are places to cut, not parts. Big ones first so a small part stays visible on top.
    const order = list.filter((q) => q.cut && q.cut.plug).sort((a, b) => (b.volume || 0) - (a.volume || 0));
    const c = new THREE.Color();
    for (const cand of order) {
      const cut = cand.cut; const nn = cut.n, d = cut.d;
      c.set(SPLIT_COLORS[(cand.id - 1) % SPLIT_COLORS.length]);
      if (focusId != null && cand.id !== focusId) c.lerp(neutral, 0.4);
      const pl = cut.plug;
      let side = 1;
      if (!pl && cand.volHigh != null) side = cand.volHigh <= cand.volLow ? 1 : -1;
      for (let i = 0; i < n; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const h = nn[0] * x + nn[1] * y + nn[2] * z - d;
        let inside;
        if (pl) {
          if (h < -0.05 || h > pl.height + 0.05) continue;
          if (pl.cap && pl.cap.n[0] * x + pl.cap.n[1] * y + pl.cap.n[2] * z > pl.cap.d + 0.05) continue;
          const u = pl.u[0] * x + pl.u[1] * y + pl.u[2] * z, v = pl.v[0] * x + pl.v[1] * y + pl.v[2] * z;
          inside = false;
          for (let a = 0, b = pl.hull.length - 1; a < pl.hull.length; b = a++) {
            const [xi, yi] = pl.hull[a], [xj, yj] = pl.hull[b];
            if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
          }
        } else inside = h * side > -0.05;
        if (inside) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      }
    }
    col.needsUpdate = true;
    this.baseMat.vertexColors = true; this.baseMat.color.set(0xffffff); this.baseMat.needsUpdate = true;
    this.viewer.requestRender();
  }

  /** one click on the neutral model = a surface point + face normal (world, Y-up mm) for the "add a shape" tool */
  onSurfacePick(cb) { this.surfaceCb = cb; }
  setSurfacePick(on) {
    this.surfaceOn = !!on;
    this.viewer.renderer.domElement.style.cursor = on ? 'crosshair' : '';
  }

  _bindPick() {
    const el = this.viewer.renderer.domElement;
    const ray = new THREE.Raycaster();
    let sx = 0, sy = 0, t0 = 0;
    // dragging a hand-placed connector in the model: press on its ghost, move along the seam, release
    const rayEv = (e) => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
      const ph = this.parts.length ? ray.intersectObjects(this.parts.map((q) => q.mesh), false)[0] : null;
      return {
        ray: { o: [ray.ray.origin.x, ray.ray.origin.y, ray.ray.origin.z], d: [ray.ray.direction.x, ray.ray.direction.y, ray.ray.direction.z] },
        hit: ph && ph.face ? { point: [ph.point.x - ph.object.position.x, ph.point.y - ph.object.position.y, ph.point.z - ph.object.position.z], normal: ph.face.normal.clone().transformDirection(ph.object.matrixWorld).toArray() } : null,
      };
    };
    let drag = null;
    el.addEventListener('touchstart', (e) => {   // a finger on a hand-placed connector drags it instead of scrolling the page
      if (e.touches.length !== 1 || !this.active || !this.connOn || !this.dragCb || !e.cancelable) return;
      const t = e.touches[0], r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((t.clientX - r.left) / r.width) * 2 - 1, -((t.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
      if (ray.intersectObjects(this.connGroup.children, true).some((h) => h.object.userData.connId != null)) e.preventDefault();
    }, { passive: false, capture: true });
    el.addEventListener('pointerdown', (e) => {
      sx = e.clientX; sy = e.clientY; t0 = performance.now();
      if (!this.active || !this.connOn || !this.dragCb || e.button !== 0) return;
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
      const gh = ray.intersectObjects(this.connGroup.children, true).find((h) => h.object.userData.connId != null);
      if (!gh) return;
      drag = { id: gh.object.userData.connId, moved: false };
      if (this.viewer.controls) this.viewer.controls.enabled = false;
      el.setPointerCapture?.(e.pointerId);
      this.dragCb({ phase: 'start', ghostId: drag.id });
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 4) drag.moved = true;
      if (drag.moved) this.dragCb({ phase: 'move', ghostId: drag.id, ...rayEv(e) });
    });
    const endDrag = (e) => {
      if (!drag) return;
      const was = drag; drag = null;
      if (this.viewer.controls) this.viewer.controls.enabled = true;
      el.releasePointerCapture?.(e.pointerId);
      this.dragCb({ phase: 'end', ghostId: was.id, moved: was.moved });
      this._dragEndAt = performance.now();
    };
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('pointerup', (e) => { endDrag(e); }, true);
    el.addEventListener('pointerup', (e) => {
      if (!this.active) return;
      if (this._dragEndAt && performance.now() - this._dragEndAt < 30) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 5 || performance.now() - t0 > 600) return;
      const r = el.getBoundingClientRect();
      if (this.connOn && this.connCb) {
        ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
        const gh = ray.intersectObjects(this.connGroup.children, true).find((h) => h.object.userData.connId != null);
        const ph = this.parts.length ? ray.intersectObjects(this.parts.map((q) => q.mesh), false)[0] : null;
        this.connCb({
          ghostId: gh ? gh.object.userData.connId : null,
          ray: { o: [ray.ray.origin.x, ray.ray.origin.y, ray.ray.origin.z], d: [ray.ray.direction.x, ray.ray.direction.y, ray.ray.direction.z] },
          hit: ph && ph.face ? { point: [ph.point.x - ph.object.position.x, ph.point.y - ph.object.position.y, ph.point.z - ph.object.position.z], normal: ph.face.normal.clone().transformDirection(ph.object.matrixWorld).toArray() } : null,
        });
        return;
      }
      if (!this.surfaceOn && this.planeClickCb && this.planeObj && this.base && !this.parts.length) {
        ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
        const hit = ray.intersectObject(this.base, false)[0];
        if (hit) {
          const out = { point: [hit.point.x, hit.point.y, hit.point.z] };
          if (hit.face) {   // the face that was hit: its normal and its exact plane (through one of its corners), so a cut can lie flat on it
            const nrm = hit.face.normal.clone().transformDirection(this.base.matrixWorld).normalize(), pa = this.base.geometry.attributes.position, v = new THREE.Vector3().fromBufferAttribute(pa, hit.face.a).applyMatrix4(this.base.matrixWorld);
            out.normal = [nrm.x, nrm.y, nrm.z]; out.d = nrm.dot(v); out.v = [v.x, v.y, v.z];
          }
          this.planeClickCb(out);
        }
        return;
      }
      if (this.surfaceOn && this.surfaceCb && this.base && !this.parts.length) {
        ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
        const hit = ray.intersectObject(this.base, false)[0];
        if (hit && hit.face) {
          const nrm = hit.face.normal.clone().transformDirection(this.base.matrixWorld).normalize();
          this.surfaceCb({ point: [hit.point.x, hit.point.y, hit.point.z], normal: [nrm.x, nrm.y, nrm.z] });
        }
        return;
      }
      if (this.bedOn && this.pickCb) {
        ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
        const bh = ray.intersectObjects(this.bedMeshes.filter(Boolean), false)[0];
        this.pickCb(bh ? bh.object.userData.partIndex : -1);
        return;
      }
      if (!this.parts.length || !this.pickCb) return;
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.viewer.camera);
      const hit = ray.intersectObjects(this.parts.map((p) => p.mesh), false)[0];
      this.pickCb(hit ? hit.object.userData.partIndex : -1);
    });
  }

  _updateLabels() {
    if (!this.active || !this.labels.length) return;
    const w = this.viewer.container.clientWidth, h = this.viewer.container.clientHeight;
    const v = new THREE.Vector3();
    const lr = this.layer.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, sn = (n) => Math.round(n * dpr) / dpr, fx = sn(lr.left) - lr.left, fy = sn(lr.top) - lr.top;   // the layer itself can sit on a fractional pixel
    for (const l of this.labels) {
      v.copy(l.world()).project(this.viewer.camera);
      const visible = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      const off = (this._hideOv && (l.kind === 'cand' || l.kind === 'cut' || l.kind === 'plane' || l.kind === 'planerot')) || ((l.kind === 'plane' || l.kind === 'planerot') && this.planeChipOff);
      l.el.style.display = visible && !off ? '' : 'none';
      if (visible && !off && l.icon) {   // the chip's arrow turns with the cut normal as seen on screen
        const hh = l.dir(), p2 = hh.center.clone().addScaledVector(hh.n, hh.dirLen || 5).project(this.viewer.camera);
        const dx = (p2.x - v.x) * w, dy = -(p2.y - v.y) * h;
        const deg = Math.round(Math.atan2(dx, -dy) * 180 / Math.PI * 2) / 2, tf = `rotate(${Math.abs(deg) < 1 ? 0 : deg}deg)`;
        if (l.icon._tf !== tf) { l.icon._tf = tf; l.icon.style.transform = tf; }
      }
      if (visible && !off) {
        // whole device pixels only: a fractional translate makes the browser resample the text (blurry labels); half the size is rounded too
        const x = sn(((v.x + 1) / 2) * w + (l.dx || 0) - l.el.offsetWidth / 2) + fx, y = sn(((1 - v.y) / 2) * h - l.el.offsetHeight / 2) + fy;
        const tf = `translate(${x}px, ${y}px)`;
        if (l._tf !== tf) { l._tf = tf; l.el.style.transform = tf; }
      }
    }
  }

  // ---- hand-placed connectors ---------------------------------------------------------------------------------------
  onConnPick(cb) { this.connCb = cb; }
  onConnDrag(cb) { this.dragCb = cb; }
  setConnPick(on) {
    this.connOn = !!on;
    this.viewer.renderer.domElement.style.cursor = on ? 'crosshair' : '';
  }

  /** snap grid on the cut plane: line segments (pairs of x,y,z) + node points (x,y,z) */
  setGrid(linePts, nodePts) {
    for (const k of ['gridLines', 'gridNodes']) { const o = this[k]; if (o) { this.connGroup.remove(o); o.geometry.dispose(); o.material.dispose(); this[k] = null; } }
    if (linePts && linePts.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(linePts, 3));
      this.gridLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.45, depthTest: false }));
      this.gridLines.renderOrder = 18; this.connGroup.add(this.gridLines);
    }
    if (nodePts && nodePts.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(nodePts, 3));
      this.gridNodes = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xfacc15, size: 6, sizeAttenuation: false, transparent: true, opacity: 0.95, depthTest: false }));
      this.gridNodes.renderOrder = 19; this.connGroup.add(this.gridNodes);
    }
    this.viewer.requestRender();
  }

  /** outline of the seam (section of the model on the cut plane), drawn through the model: pairs of points (x,y,z) */
  setSeamLines(points) {
    if (this.seamObj) { this.connGroup.remove(this.seamObj); this.seamObj.geometry.dispose(); this.seamObj.material.dispose(); this.seamObj = null; }
    if (points && points.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(points, 3));
      this.seamObj = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95, depthTest: false }));
      this.seamObj.renderOrder = 20;
      this.connGroup.add(this.seamObj);
    }
    this.viewer.requestRender();
  }

  /**
   * Connectors as bodies you can see through the model. Per item: the peg (solid, amber) and the socket (cyan frame, a bit bigger, deeper).
   * items: [{id, p, n, u, v, type:'round'|'rect'|'snap', w, l, rot, h, t, fixed:'low'|'high'|'loose', c}]  (world, Y-up mm)
   */
  setConnGhosts(items, selId = null) {
    for (const ch of this.connGroup.children.slice()) if (ch.userData.ghost) { this.connGroup.remove(ch); ch.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); }
    for (const it of items || []) {
      const sel = it.id === selId;
      const grp = new THREE.Group(); grp.userData.ghost = true;
      const U = new THREE.Vector3(...it.u), N = new THREE.Vector3(...it.n), V = new THREE.Vector3(...it.v);
      grp.matrix.makeBasis(U, N, V.clone().negate()); grp.matrix.setPosition(...it.p); grp.matrixAutoUpdate = false; grp.matrixWorldNeedsUpdate = true;
      const geo = (grow, h) => {
        if (it.type === 'rect') return new THREE.BoxGeometry(it.w + 2 * grow, h, (it.l || it.w) + 2 * grow);
        return new THREE.CylinderGeometry(it.w / 2 + grow, it.w / 2 + grow, h, 32);
      };
      const place = (m, y0, y1) => { m.position.y = (y0 + y1) / 2; if (it.type === 'rect') m.rotation.y = (it.rot || 0) * Math.PI / 180; return m; };
      const dir = it.fixed === 'high' ? -1 : 1;
      const h = Math.max(1, it.h), t = Math.max(h * 0.5, it.t || h + 0.4);
      const colPeg = sel ? 0xffffff : 0xf59e0b;
      const addBody = (y0, y1, grow, solid) => {
        const g = geo(grow, Math.abs(y1 - y0));
        if (solid) {
          const m = place(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: colPeg, transparent: true, opacity: sel ? 0.8 : 0.6, depthTest: false })), y0, y1);
          m.userData.connId = it.id; m.renderOrder = 22; grp.add(m);
        } else {
          const e = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: sel ? 0xffffff : 0x22d3ee, transparent: true, opacity: 0.95, depthTest: false }));
          place(e, y0, y1); e.renderOrder = 21; grp.add(e);
        }
      };
      if (it.fixed === 'loose') {
        addBody(-(t - 0.2), t - 0.2, 0, true);
        addBody(-t, t, it.c || 0, false);
      } else {
        if (!it.outline) addBody(0, dir * h, 0, true);
        addBody(0, dir * t, it.c || 0, false);
        if (it.type === 'snap') { // the ridge near the tip
          const rg = new THREE.Mesh(new THREE.CylinderGeometry(it.w / 2 + 0.35, it.w / 2 + 0.35, 0.5, 24), new THREE.MeshBasicMaterial({ color: colPeg, transparent: true, opacity: 0.6, depthTest: false }));
          rg.position.y = dir * (h - 0.8); rg.userData.connId = it.id; rg.renderOrder = 22; grp.add(rg);
        }
      }
      this.connGroup.add(grp);
    }
    this.viewer.requestRender();
  }

  clearAll() {
    this.setJointMarks([]); this.setWarnMarks([]); this.setCutHandles([]); this.setPlaneRot(null);
    this.showBed(null);
    this.setParts([], []);
    this.setPreview(null);
    this.showPlane(null);
    this.showCandidates([], null);
    this.setSeamLines(null); this.setConnGhosts([], null);
  }
}
