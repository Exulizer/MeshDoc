import * as THREE from 'three';
import { buildProxy, proxyColors } from './lodproxy.js?v=2.0.0';
const PROXIES = new WeakMap(); // geometry -> coarse stand-in (kept out of userData: BufferGeometry.clone() would copy it as JSON)
import { OrbitControls } from '../vendor/three/OrbitControls.js?v=2.0.0';
import { perf } from './perf.js?v=2.0.0';

export class Viewport3D {
  constructor(canvasContainer) {
    this.container = canvasContainer;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.bedGrid = null;
    this.frontLight = null;

    // Mesh references
    this.originalMesh = null;
    this.repairedMesh = null;
    this.activeMeshType = 'original'; // 'original' | 'repaired' | 'split'
    this.errorLinesGroup = new THREE.Group();
    this.overhangGroup = new THREE.Group();
    this.holeGroup = new THREE.Group();      // hole contours (child of originalMesh)
    this.patchOverlay = null;                 // green mesh of filled patches (child of repairedMesh)
    this.showPatches = false;
    this._holeLines = null; this._holeFan = null; this._holeDots = null;
    this._holeRanges = null; this._holeTriOwner = null; this._holeLabels = [];
    this._hiddenMaterial = null;
    this.checkGroup = null;                   // result overlay of the thickness / self-intersection checks

    // Visual options
    this.showWireframe = false;
    this.showBed = true;
    this.bedDims = null;   // {x, z} in mm: a real print bed (split mode); null = the default square grid
    this.showErrors = true;
    this.showOverhangs = false;

    // Materials
    this.materials = {
      holeLines: new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }),
      holeFan: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false }),
      holeDots: new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, vertexColors: true, depthTest: false, transparent: true }),
      patch: new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.85, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      original: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.35,
        metalness: 0.15,
        flatShading: true,
        side: THREE.DoubleSide,
      }),
      repaired: new THREE.MeshStandardMaterial({
        color: 0x10b981,
        roughness: 0.35,
        metalness: 0.15,
        flatShading: true,
        side: THREE.DoubleSide,
      }),
      shell: new THREE.MeshStandardMaterial({
        roughness: 0.4,
        metalness: 0.1,
        flatShading: true,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
      wireframe: new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
        wireframe: true,
      }),
      openEdge: new THREE.LineBasicMaterial({
        color: 0xef4444,
        linewidth: 3,
        depthTest: false,
        transparent: true,
      }),
      nonManifoldEdge: new THREE.LineBasicMaterial({
        color: 0xf59e0b,
        linewidth: 3,
        depthTest: false,
        transparent: true,
      }),
      overhang: new THREE.MeshBasicMaterial({
        color: 0xef4444,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
      overhangHeatmap: new THREE.MeshBasicMaterial({
        side: THREE.DoubleSide,
        transparent: false,
        opacity: 1,
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    };

    this.needsRender = true;
    this.isInteracting = false;
    this.dampingFrames = 0;
    this._frameHooks = [];      // called after every rendered frame (labels of overlays)
    this._modelHidden = false;  // split mode shows its own meshes and hides the repair meshes

    this.init();
  }

  init() {
    const width = this.container.clientWidth || 800;
    const height = this.container.clientHeight || 500;

    // Scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0a0d14);

    // Camera with optimized near/far planes for high-precision Z-buffer resolution (eliminates Z-fighting)
    this.camera = new THREE.PerspectiveCamera(45, width / height, 1, 3000);
    this.camera.position.set(150, 150, 150);

    // Ultra-optimized WebGL Renderer with full 32-bit floating point precision
    this.renderer = new THREE.WebGLRenderer({
      antialias: !perf.eco,   // eco mode (notebook / weak GPU): no multisampling
      alpha: false,
      powerPreference: perf.eco ? 'low-power' : 'default',   // eco: stay on the integrated GPU, the discrete one is what spins notebook fans up
      precision: 'highp',
    });
    this.renderer.debug.checkShaderErrors = false; // skips the blocking shader-link check, shaders compile in parallel
    this.renderer.setClearColor(0x0a0d14, 1);
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, perf.eco ? 1 : 1.5));
    this.renderer.shadowMap.enabled = false; // Disable heavy shadow maps (eliminates GPU overheating & screen flickering)
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.id = 'viewportCanvas';
    this.renderer.domElement.style.background = '#0a0d14';

    this.container.appendChild(this.renderer.domElement);

    // GPU context loss (driver reset, memory pressure): let the browser restore it, three.js re-uploads the buffers
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => e.preventDefault());
    this.renderer.domElement.addEventListener('webglcontextrestored', () => this.requestRender());

    // Orbit Controls with Demand-Driven Change Listeners
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 3000;
    this.controls.minDistance = 2;

    // Touch: 1 finger turns the model, 2 fingers zoom (pinch). The page scrolls from everywhere outside the viewer.
    this.controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN
    };

    this.controls.addEventListener('change', () => this.requestRender());
    this.controls.addEventListener('start', () => { this.isInteracting = true; this._lowRes(true); this._wake(); });
    this.controls.addEventListener('end', () => {
      this.isInteracting = false;
      this.dampingFrames = 30; // Allow damping to settle smoothly
      this._wake();
    });

    // Lights
    this.setupLighting();

    // 3D Printer Bed Grid
    this.setupBuildBed();

    // Error lines group
    this.scene.add(this.errorLinesGroup);

    // Mobile touch coordination: eliminates scroll-trap on small screens
    this.setupMobileTouchHandling();

    // Resize listeners with debouncing
    this.resizeTimeout = null;
    window.addEventListener('resize', () => {
      clearTimeout(this.resizeTimeout);
      this.resizeTimeout = setTimeout(() => this.onResize(), 60);
    });

    if (window.ResizeObserver && this.container) {
      this.resizeObserver = new ResizeObserver(() => {
        clearTimeout(this.resizeTimeout);
        this.resizeTimeout = setTimeout(() => this.onResize(), 60);
      });
      this.resizeObserver.observe(this.container);
    }

    // Animation Loop (Demand-driven: 0% GPU load when idle)
    this.animate = this.animate.bind(this);
    this._looping = false; this._wake();
    perf.onChange(() => { if (this.renderer) { const pr = Math.min(window.devicePixelRatio || 1, perf.eco ? 1 : 1.5); this._fullPR = null; this.renderer.setPixelRatio(pr); this.onResize?.(); } });
  }

  setupMobileTouchHandling() {
    const canvas = this.renderer.domElement;
    if (!canvas) return;
    // touch-action must be static (the browser reads it when a touch starts): the viewer owns every finger on it
    canvas.style.touchAction = 'none';

    // the short usage hint fades out by itself
    const hint = document.getElementById('viewerTouchHint');
    setTimeout(() => {
      if (!hint) return;
      hint.style.opacity = '0';
      setTimeout(() => { hint.style.display = 'none'; }, 350);
    }, 4000);
  }

  setupLighting() {
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x475569, 0.65);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 0.85);
    this.keyLight.position.set(120, 200, 150);
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0xffffff, 0.35);
    this.fillLight.position.set(-150, 50, -120);
    this.scene.add(this.fillLight);

    // Front fill light (illuminates front facets neutrally)
    this.frontLight = new THREE.DirectionalLight(0xffffff, 0.25);
    this.frontLight.position.set(-80, 90, 180);
    this.scene.add(this.frontLight);

    this.rimLight = new THREE.DirectionalLight(0xffffff, 0.20);
    this.rimLight.position.set(0, -100, -100);
    this.scene.add(this.rimLight);
  }

  /** a real print bed (width x depth in mm) instead of the square default grid; null goes back */
  setBedDims(d) {
    const same = (!d && !this.bedDims) || (d && this.bedDims && d.x === this.bedDims.x && d.z === this.bedDims.z);
    if (same) return;
    this.bedDims = d ? { x: d.x, z: d.z } : null; this._lastBedSize = null;
    this.setupBuildBed(); this.requestRender();
  }

  setupBuildBed(isLight = (document.documentElement.getAttribute('data-theme') === 'light'), size = 220) {
    if (this.bedGrid) {
      this.scene.remove(this.bedGrid);
      this.bedGrid.traverse((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
          else child.material.dispose();
        }
      });
    }

    const bedGroup = new THREE.Group();

    // Grid size adapts to model: min 220mm (standard build plate), grows with model after scaling.
    // Divisions scale proportionally (capped at 50 to avoid dense-line performance issues).
    const dims = this.bedDims;
    const sx = dims ? dims.x : size, sz = dims ? dims.z : size;
    const divisions = Math.min(50, Math.round(size / 10));
    const centerColor = isLight ? 0x0284c7 : 0x38bdf8;
    const gridColor = isLight ? 0x64748b : 0x222f46;
    let grid;
    if (dims) {
      // real bed: one line per 10 mm (20 mm on big beds), centre axes highlighted
      const step = Math.max(sx, sz) > 320 ? 20 : 10, pos = [], cpos = [];
      for (let x = -sx / 2; x <= sx / 2 + 1e-6; x += step) (Math.abs(x) < 1e-6 ? cpos : pos).push(x, 0, -sz / 2, x, 0, sz / 2);
      for (let z = -sz / 2; z <= sz / 2 + 1e-6; z += step) (Math.abs(z) < 1e-6 ? cpos : pos).push(-sx / 2, 0, z, sx / 2, 0, z);
      grid = new THREE.Group();
      const mk = (arr, col) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); const m = new THREE.LineBasicMaterial({ color: col, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }); return new THREE.LineSegments(g, m); };
      grid.add(mk(pos, gridColor)); if (cpos.length) grid.add(mk(cpos, centerColor));
    } else grid = new THREE.GridHelper(size, divisions, centerColor, gridColor);
    grid.position.y = -0.02;
    if (grid.material) {
      grid.material.polygonOffset = true;
      grid.material.polygonOffsetFactor = 1;
      grid.material.polygonOffsetUnits = 1;
      grid.material.depthWrite = true;
    }
    bedGroup.add(grid);

    // Build plate surface (opaque with depthWrite and polygonOffset to eliminate transparent queue sorting artifacts)
    const planeGeo = new THREE.PlaneGeometry(sx, sz);
    const planeMat = new THREE.MeshBasicMaterial({
      color: isLight ? 0xffffff : 0x121824,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
    const plate = new THREE.Mesh(planeGeo, planeMat);
    plate.rotation.x = -Math.PI / 2;
    plate.position.y = -0.04;
    bedGroup.add(plate);

    // Build plate border frame
    const frameGeo = new THREE.EdgesGeometry(planeGeo);
    const frameMat = new THREE.LineBasicMaterial({
      color: isLight ? 0x334155 : 0x38bdf8,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const frame = new THREE.LineSegments(frameGeo, frameMat);
    frame.rotation.x = -Math.PI / 2;
    frame.position.y = -0.02;
    bedGroup.add(frame);

    // branding on the plate (real bed only): name + the real size, lying flat at the front edge
    if (dims) {
      const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256;
      const cx = cv.getContext('2d'), ink = isLight ? '2,132,199' : '56,189,248';
      cx.textBaseline = 'alphabetic';
      cx.fillStyle = `rgba(${ink},0.55)`; cx.font = '700 150px Inter, system-ui, sans-serif'; cx.fillText('MeshDoc', 8, 150);
      cx.fillStyle = `rgba(${ink},0.4)`; cx.font = '500 56px Inter, system-ui, sans-serif'; cx.fillText(`${Math.round(sx)} × ${Math.round(sz)} mm  ·  meshdoc.de`, 14, 232);
      const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4;
      const bw = Math.min(sx * 0.62, 150), bh = bw / 4;
      const bm = new THREE.Mesh(new THREE.PlaneGeometry(bw, bh), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      bm.rotation.x = -Math.PI / 2; bm.position.set(-sx / 2 + bw / 2 + 6, 0.02, sz / 2 - bh / 2 - 5); bm.renderOrder = 1;
      bedGroup.add(bm);
    }

    this.bedGrid = bedGroup;
    this.bedGrid.visible = this.showBed;
    this.scene.add(bedGroup);
  }

  setTheme(theme) {
    const isLight = theme === 'light';
    const bgColor = isLight ? 0xedf2f7 : 0x0a0d14;
    const bgCss = isLight ? '#edf2f7' : '#0a0d14';

    if (this.scene) {
      this.scene.background = new THREE.Color(bgColor);
    }
    if (this.renderer) {
      this.renderer.setClearColor(bgColor, 1);
      if (this.renderer.domElement) {
        this.renderer.domElement.style.background = bgCss;
      }
    }

    // Update Lighting for Light / Dark environment
    if (this.hemiLight) {
      if (isLight) {
        this.hemiLight.color.setHex(0xffffff);
        this.hemiLight.groundColor.setHex(0xcbd5e1);
        this.hemiLight.intensity = 0.75;
      } else {
        this.hemiLight.color.setHex(0xdbeafe);
        this.hemiLight.groundColor.setHex(0x1e293b);
        this.hemiLight.intensity = 0.6;
      }
    }
    if (this.fillLight) {
      this.fillLight.color.setHex(0xffffff);
      this.fillLight.intensity = isLight ? 0.35 : 0.35;
    }
    if (this.rimLight) {
      this.rimLight.color.setHex(0xffffff);
      this.rimLight.intensity = isLight ? 0.15 : 0.20;
    }
    if (this.frontLight) {
      this.frontLight.color.setHex(0xffffff);
      this.frontLight.intensity = isLight ? 0.25 : 0.25;
    }

    // Update Build Bed Colors
    this.setupBuildBed(isLight);

    // Update Materials for crisp contrast
    if (this.materials) {
      if (this.materials.original) {
        this.materials.original.color.setHex(isLight ? 0x0284c7 : 0x38bdf8);
        this.materials.original.needsUpdate = true;
      }
      if (this.materials.repaired) {
        this.materials.repaired.color.setHex(isLight ? 0x059669 : 0x10b981);
        this.materials.repaired.needsUpdate = true;
      }
      if (this.materials.wireframe) {
        this.materials.wireframe.color.setHex(isLight ? 0x334155 : 0x94a3b8);
        this.materials.wireframe.opacity = isLight ? 0.5 : 0.35;
        this.materials.wireframe.needsUpdate = true;
      }
      if (this.materials.openEdge) {
        this.materials.openEdge.color.setHex(isLight ? 0xdc2626 : 0xef4444);
        this.materials.openEdge.needsUpdate = true;
      }
      if (this.materials.nonManifoldEdge) {
        this.materials.nonManifoldEdge.color.setHex(isLight ? 0xd97706 : 0xf59e0b);
        this.materials.nonManifoldEdge.needsUpdate = true;
      }
    }

    this.requestRender();
  }

  requestRender() {
    this.needsRender = true;
    this._wake();
  }

  /** the frame loop only runs while there is something to draw: idle = no frame callbacks at all (CPU / battery) */
  _wake() {
    if (this._looping || !this.animate) return;
    this._looping = true; requestAnimationFrame(this.animate);
  }

  /** while the user drags the view: draw at pixel ratio 1 (about 2x fewer pixels), full sharpness again a moment after he lets go */
  /** very dense meshes (> 500k triangles): a coarse stand-in is drawn while the view is dragged, otherwise weak GPUs freeze */
  _swapProxy(on) {
    for (const mesh of [this.originalMesh, this.repairedMesh]) {
      if (!mesh || !mesh.geometry) continue;
      if (on) {
        if (!mesh.visible || mesh._fullGeo) continue;
        const g = mesh.geometry, pos = g.getAttribute('position');
        const tris = g.index ? g.index.count / 3 : pos.count / 3;
        if (tris <= 500000) continue;
        let entry = PROXIES.get(g);
        if (entry === undefined) {
          const r = buildProxy(pos.array instanceof Float32Array ? pos.array : Float32Array.from(pos.array), g.index ? g.index.array : null);
          if (r) { const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(r.positions, 3)); geo.setIndex(new THREE.BufferAttribute(r.indices, 1)); geo.computeVertexNormals(); entry = { geo, cid: r.cid, count: r.count, ver: -1 }; } else entry = null;
          PROXIES.set(g, entry);
        }
        // the materials use vertex colours (parts view): copy them over, and again whenever they changed since
        const col = g.getAttribute('color');
        if (entry && col && entry.ver !== col.version) {
          entry.geo.setAttribute('color', new THREE.BufferAttribute(proxyColors(entry.cid, entry.count, col.array, col.itemSize), 3));
          entry.ver = col.version;
        }
        const proxy = entry ? entry.geo : null;
        if (proxy) { mesh._fullGeo = g; mesh.geometry = proxy; }
      } else if (mesh._fullGeo) {
        mesh.geometry = mesh._fullGeo; mesh._fullGeo = null; this.needsRender = true;
      }
    }
  }

  _lowRes(on) {
    if (!this.renderer) return;
    this._swapProxy(on);
    if (on) {
      clearTimeout(this._hiT); this._hiT = null;
      if (this._fullPR == null) this._fullPR = this.renderer.getPixelRatio();
      if (this._fullPR > 1) { this.renderer.setPixelRatio(1); this.onResize?.(); }
    } else if (this._fullPR != null) {
      const pr = this._fullPR; this._fullPR = null;
      if (this.renderer.getPixelRatio() !== pr) { this.renderer.setPixelRatio(pr); this.onResize?.(); this.needsRender = true; }
    }
  }

  /** Split mode: hide / restore the repair meshes (the split view brings its own). */
  setModelHidden(hidden) {
    this._modelHidden = !!hidden;
    this.switchViewMode(this.activeMeshType);
  }

  animate() {
    if (perf.eco && this.isInteracting && perf.reason !== 'touch') {   // eco (notebook): at most ~30 frames per second while dragging; phones and tablets keep the full refresh rate
      const now = performance.now();
      if (now - (this._lastFrame || 0) < 30) { requestAnimationFrame(this.animate); return; }
      this._lastFrame = now;
    }
    let requireRender = this.needsRender || this.isInteracting;
    let more = this.isInteracting || this.needsRender;

    if (this.controls.enableDamping) {
      const updated = this.controls.update();
      if (updated || this.dampingFrames > 0) {
        requireRender = true; more = true;
        if (this.dampingFrames > 0) this.dampingFrames--;
      }
    }

    if (requireRender) {
      this.renderer.render(this.scene, this.camera);
      this._updateShellLabels();
      this._updateHoleLabels();
      this._placePartGuide();
      for (const h of this._frameHooks) h();
      this.needsRender = false;
    }
    if (more || this.needsRender) requestAnimationFrame(this.animate);
    else {
      this._looping = false;   // idle: stop; the next requestRender / drag wakes the loop
      if (this._fullPR != null && !this._hiT) this._hiT = setTimeout(() => { this._hiT = null; if (!this.isInteracting) this._lowRes(false); }, 250);
    }
  }

  onResize() {
    if (!this.container || !this.renderer || !this.camera) return;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  /**
   * Set the active original geometry
   * @param {THREE.BufferGeometry} geometry
   */
  /** Very dense meshes render at pixel ratio 1 to keep GPU load and heat down; normal ones keep up to 1.5. */
  _adaptPixelRatio(geometry) {
    const tris = geometry.index ? geometry.index.count / 3 : geometry.getAttribute('position').count / 3;
    const want = Math.min(window.devicePixelRatio || 1, tris > 400000 || perf.eco ? 1 : 1.5);
    if (this.renderer.getPixelRatio() !== want) this.renderer.setPixelRatio(want);
  }

  setOriginalGeometry(geometry) {
    if (this.repairedMesh) {
      this.repairedMesh.remove(this.overhangGroup);
      this.scene.remove(this.repairedMesh);
      if (this.repairedMesh.geometry) {
        this.repairedMesh.geometry.dispose();
      }
      this.repairedMesh = null;
    }

    if (this.originalMesh) {
      this.originalMesh.remove(this.errorLinesGroup);
      this.originalMesh.remove(this.overhangGroup);
      this.scene.remove(this.originalMesh);
      if (this.originalMesh.geometry) {
        this.originalMesh.geometry.dispose();
      }
      this.originalMesh = null;
    }

    this.showWireframe = false;
    this.materials.original.wireframe = false;
    this.materials.repaired.wireframe = false;

    this.clearOverhangHighlights();
    this.clearErrorHighlights();
    this.clearHoleContours();
    this.clearPatchOverlay();
    this.clearCheckOverlay();

    this.originalMesh = new THREE.Mesh(geometry, this.materials.original);
    this._adaptPixelRatio(geometry);
    this.originalMesh.add(this.holeGroup);
    this.errorLinesGroup.position.set(0, 0, 0);
    this.overhangGroup.position.set(0, 0, 0);
    this.originalMesh.add(this.errorLinesGroup);
    this.originalMesh.add(this.overhangGroup);
    this.scene.add(this.originalMesh);

    this.switchViewMode('original');
    this.fitCameraToMesh(this.originalMesh);
    this.requestRender();
  }

  /**
   * Set the repaired geometry
   * @param {THREE.BufferGeometry} geometry
   * @param {boolean} [isSmooth=false]
   */
  setRepairedGeometry(geometry, isSmooth = false) {
    if (this.repairedMesh) {
      this.repairedMesh.remove(this.overhangGroup);
      this.scene.remove(this.repairedMesh);
      this.repairedMesh.geometry.dispose();
    }

    this.materials.repaired.flatShading = !isSmooth;
    this.materials.repaired.needsUpdate = true;

    this.clearPatchOverlay();
    this.clearCheckOverlay();
    this.repairedMesh = new THREE.Mesh(geometry, this.materials.repaired);
    this._adaptPixelRatio(geometry);
    this.overhangGroup.position.set(0, 0, 0);
    this.repairedMesh.add(this.overhangGroup);
    this.scene.add(this.repairedMesh);
    this.setPatchOverlay(geometry);

    this.switchViewMode('repaired');
    this.requestRender();
  }

  /**
   * Update error line highlights on model
   * @param {Object} errorLines - { openEdges: Float32Array, nonManifoldEdges: Float32Array }
   */
  setErrorHighlights(errorLines) {
    this.clearErrorHighlights();
    this.errorLinesGroup.position.set(0, 0, 0);
    if (!this.showErrors || !errorLines) {
      this.requestRender();
      return;
    }

    if (errorLines.openEdges && errorLines.openEdges.length > 0) {
      const openGeo = new THREE.BufferGeometry();
      openGeo.setAttribute('position', new THREE.BufferAttribute(errorLines.openEdges, 3));
      const openLines = new THREE.LineSegments(openGeo, this.materials.openEdge);
      openLines.renderOrder = 999;
      this.errorLinesGroup.add(openLines);
    }

    if (errorLines.nonManifoldEdges && errorLines.nonManifoldEdges.length > 0) {
      const nmGeo = new THREE.BufferGeometry();
      nmGeo.setAttribute('position', new THREE.BufferAttribute(errorLines.nonManifoldEdges, 3));
      const nmLines = new THREE.LineSegments(nmGeo, this.materials.nonManifoldEdge);
      nmLines.renderOrder = 999;
      this.errorLinesGroup.add(nmLines);
    }

    if (this.originalMesh && this.errorLinesGroup.parent !== this.originalMesh) {
      this.originalMesh.add(this.errorLinesGroup);
    }

    this.requestRender();
  }

  clearErrorHighlights() {
    while (this.errorLinesGroup.children.length > 0) {
      const child = this.errorLinesGroup.children[0];
      this.errorLinesGroup.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
    this.requestRender();
  }

  /**
   * Update overhang highlights on model (traffic-light heatmap or red facet overlay)
   * @param {Float32Array} trianglesBuffer - Float32Array containing x,y,z of 3 vertices per overhang triangle
   * @param {Float32Array} [colorsBuffer] - Float32Array containing r,g,b of 3 vertices per overhang triangle
   */
  /** Fades the overhang overlay to `to` (0 or 1). Instant with "reduce motion". */
  _fadeOverhangs(to, ms) {
    const mat = this.materials.overhangHeatmap;
    cancelAnimationFrame(this._ohFade);
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !ms) {
      mat.opacity = to; mat.transparent = to < 1;
      if (to === 0 && this.overhangGroup) this.overhangGroup.visible = false;
      this.requestRender(); return;
    }
    const from = mat.opacity, t0 = performance.now();
    mat.transparent = true;
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / ms), e = k * k * (3 - 2 * k);
      mat.opacity = from + (to - from) * e;
      this.requestRender();
      if (k < 1) { this._ohFade = requestAnimationFrame(tick); return; }
      mat.transparent = to < 1;
      if (to === 0 && this.overhangGroup) this.overhangGroup.visible = false;
    };
    this._ohFade = requestAnimationFrame(tick);
  }

  /** The overhang overlay is a separate mesh: fade it out while parts move so it cannot lag behind; it fades back in after the re-analysis */
  suspendOverhangs() {
    if (this.overhangGroup && this.overhangGroup.visible) this._fadeOverhangs(0, 450);
  }

  setOverhangHighlights(trianglesBuffer, colorsBuffer) {
    this.clearOverhangHighlights();
    this.overhangGroup.position.set(0, 0, 0);

    if (!trianglesBuffer || trianglesBuffer.length === 0) {
      this.overhangGroup.visible = this.showOverhangs;
      this.requestRender();
      return;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(trianglesBuffer, 3));
    
    const hasColors = colorsBuffer && colorsBuffer.length > 0;
    if (hasColors) {
      // The scale colours are sRGB values; vertex colours are read as linear, which washed red out to pale pink
      const lin = new Float32Array(colorsBuffer.length);
      const c = new THREE.Color();
      for (let i = 0; i < colorsBuffer.length; i += 3) {
        c.setRGB(colorsBuffer[i], colorsBuffer[i + 1], colorsBuffer[i + 2], THREE.SRGBColorSpace);
        lin[i] = c.r; lin[i + 1] = c.g; lin[i + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(lin, 3));
    }
    geo.computeVertexNormals();

    const mat = hasColors ? this.materials.overhangHeatmap : this.materials.overhang;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 998;
    this.overhangMesh = mesh;
    this.overhangGroup.add(mesh);

    const activeTarget = (this.activeMeshType === 'repaired' && this.repairedMesh) ? this.repairedMesh : this.originalMesh;
    if (activeTarget && this.overhangGroup.parent !== activeTarget) {
      activeTarget.add(this.overhangGroup);
    }

    this.overhangGroup.visible = this.showOverhangs;
    if (hasColors && this.showOverhangs) { this.materials.overhangHeatmap.opacity = 0; this._fadeOverhangs(1, 900); }
    else { this.materials.overhangHeatmap.opacity = 1; this.materials.overhangHeatmap.transparent = false; }
    this.requestRender();
  }

  /**
   * Color every shell (separate part) of `geometry` differently, or switch the coloring off.
   * @param {boolean} enabled
   * @param {THREE.BufferGeometry} geometry - geometry of the mesh to color (original or repaired)
   * @param {Int32Array} vertexShell - shell index per position-attribute vertex (-1 = none)
   * @returns {Array<string>} CSS colors per shell index (for a legend)
   */
  setShellView(enabled, geometry, vertexShell, highlight = null) {
    // restore default materials first
    if (this.originalMesh) this.originalMesh.material = this.materials.original;
    if (this.repairedMesh) this.repairedMesh.material = this.materials.repaired;

    const palette = [];
    const mesh = [this.originalMesh, this.repairedMesh].find((m) => m && m.geometry === geometry);
    this._shellState = null;
    if (!enabled || !mesh || !vertexShell) {
      this.requestRender();
      return palette;
    }

    let maxShell = -1;
    for (let i = 0; i < vertexShell.length; i++) if (vertexShell[i] > maxShell) maxShell = vertexShell[i];
    const tmp = new THREE.Color();
    for (let s = 0; s <= maxShell; s++) {
      tmp.setHSL((s * 0.137 + 0.55) % 1, 0.7, 0.55);
      palette.push('#' + tmp.getHexString());
    }
    this._shellState = { mesh, geometry, vertexShell, palette };
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    this.materials.shell.wireframe = this.showWireframe;
    mesh.material = this.materials.shell;
    this.setShellHighlight(highlight && highlight.selected, highlight && highlight.hover);
    return palette;
  }

  /**
   * Re-colour the parts: selected parts bright, hovered part extra bright, all others dimmed
   * (only when something is selected / hovered). Cheap: only the colour attribute is rewritten.
   */
  setShellHighlight(selected = null, hover = null) {
    const st = this._shellState;
    if (!st) return;
    const { geometry, vertexShell, palette } = st;
    const attr = geometry.getAttribute('color');
    if (!attr) return;
    const hasSel = selected && selected.size > 0;
    const hasHover = hover !== null && hover !== undefined && hover >= 0;
    const dim = hasSel || hasHover;
    const base = palette.map((hex) => new THREE.Color(hex));
    const grey = new THREE.Color(0x64748b);
    const dark = new THREE.Color(0x1e2733);
    const white = new THREE.Color(0xffffff);
    const arr = attr.array;
    const lut = base.map((c, s) => {
      const on = (hasSel && selected.has(s)) || (hasHover && s === hover);
      if (!dim) return c;
      if (on) return c.clone().lerp(white, s === hover ? 0.35 : 0.18);
      return c.clone().lerp(dark, 0.78);
    });
    for (let i = 0; i < vertexShell.length; i++) {
      const s = vertexShell[i];
      const c = s >= 0 ? lut[s] : grey;
      arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
    }
    attr.needsUpdate = true;
    this.requestRender();
  }

  /**
   * Number tags floating over the parts. items: [{ index, label, center:{x,y,z} (geometry space) }] or null to hide.
   */
  setShellLabels(items, geometry) {
    if (!this._labelLayer) {
      this._labelLayer = document.createElement('div');
      this._labelLayer.className = 'shell-label-layer';
      this._labelLayer.setAttribute('aria-hidden', 'true');
      this.container.appendChild(this._labelLayer);
    }
    this._labelLayer.textContent = '';
    this._labels = [];
    const mesh = [this.originalMesh, this.repairedMesh].find((m) => m && m.geometry === geometry);
    if (!items || !items.length || !mesh) { this.requestRender(); return; }
    for (const it of items) {
      const el = document.createElement('span');
      el.className = 'shell-label';
      el.textContent = it.label;
      this._labelLayer.appendChild(el);
      this._labels.push({ el, index: it.index, mesh, local: new THREE.Vector3(it.center.x, it.center.y, it.center.z) });
    }
    this.requestRender();
  }

  setActiveShellLabel(selected, hover) {
    (this._labels || []).forEach((l) => {
      l.el.classList.toggle('selected', !!(selected && selected.has(l.index)));
      l.el.classList.toggle('hover', l.index === hover);
    });
  }

  _updateShellLabels() {
    if (!this._labels || !this._labels.length) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const v = new THREE.Vector3();
    for (const l of this._labels) {
      v.copy(l.local);
      l.mesh.localToWorld(v);
      v.project(this.camera);
      const visible = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      l.el.style.display = visible ? '' : 'none';
      if (visible) l.el.style.transform = `translate(-50%, -50%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
    }
  }

  /**
   * A click (not a drag) on a coloured part reports its index: callback(shellIndex | -1, event)
   */
  enableShellPicking(callback, getTriangleShell) {
    const el = this.renderer.domElement;
    if (this._pickHandlers) {
      el.removeEventListener('pointerdown', this._pickHandlers.down);
      el.removeEventListener('pointerup', this._pickHandlers.up);
    }
    const ray = new THREE.Raycaster();
    let sx = 0, sy = 0, t0 = 0;
    const down = (e) => { sx = e.clientX; sy = e.clientY; t0 = performance.now(); };
    const up = (e) => {
      const st = this._shellState;
      if (!st || Math.hypot(e.clientX - sx, e.clientY - sy) > 5 || performance.now() - t0 > 600) return;
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hit = ray.intersectObject(st.mesh, false)[0];
      const tri = hit && hit.faceIndex != null ? getTriangleShell()[hit.faceIndex] : -1;
      callback(tri === undefined ? -1 : tri, e);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    this._pickHandlers = { down, up };
  }

  /**
   * Visible feedback while parts move: parts turn slightly see-through with crisp edges, a thin dimension line runs from the
   * lowest point of the selected parts to the bed, a soft disc marks the spot on the bed, and a glass label shows the height.
   * Stays for a moment after the last move, then everything fades back.
   * texts: { above, onBed }
   */
  updatePartGuide(positions, vertexShell, parts, texts, opts = {}) {
    const st = this._shellState;
    const mesh = st && st.mesh;
    if (!mesh || !positions) return;
    let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, any = false;
    for (let v = 0; v < vertexShell.length; v++) {
      if (!parts.has(vertexShell[v])) continue;
      const x = positions[3 * v], y = positions[3 * v + 1], z = positions[3 * v + 2];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      any = true;
    }
    if (!any) return;
    mesh.updateMatrixWorld(true);
    const low = new THREE.Vector3((minX + maxX) / 2, minY, (minZ + maxZ) / 2).applyMatrix4(mesh.matrixWorld);
    const radius = Math.max(5, Math.min(maxX - minX, maxZ - minZ) * 0.4);
    let g = this._guide;
    if (!g) {
      const group = new THREE.Group();
      const amber = 0xfbbf24;
      const lineGeo = new THREE.CylinderGeometry(1, 1, 1, 8); lineGeo.translate(0, 0.5, 0);
      const line = new THREE.Mesh(lineGeo, new THREE.MeshBasicMaterial({ color: amber, depthTest: false, transparent: true, opacity: 0.95 }));
      const capGeo = new THREE.SphereGeometry(1, 16, 12);
      const capTop = new THREE.Mesh(capGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
      const capBot = new THREE.Mesh(capGeo, new THREE.MeshBasicMaterial({ color: amber, depthTest: false, transparent: true }));
      // soft disc on the bed (radial fade) + thin ring
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const cx = cv.getContext('2d'), grad = cx.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, 'rgba(251,191,36,.55)'); grad.addColorStop(0.7, 'rgba(251,191,36,.22)'); grad.addColorStop(1, 'rgba(251,191,36,0)');
      cx.fillStyle = grad; cx.fillRect(0, 0, 128, 128);
      const discGeo = new THREE.PlaneGeometry(2, 2); discGeo.rotateX(-Math.PI / 2);
      const disc = new THREE.Mesh(discGeo, new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthTest: false, depthWrite: false }));
      const ringGeo = new THREE.RingGeometry(0.97, 1, 64); ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: amber, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.8 }));
      [line, capTop, capBot, disc, ring].forEach((o) => { o.renderOrder = 999; group.add(o); });
      this.scene.add(group);
      const el = document.createElement('div');
      el.className = 'part-guide';
      el.setAttribute('role', 'status');
      this.container.appendChild(el);
      g = this._guide = { group, line, capTop, capBot, disc, ring, el, world: new THREE.Vector3(), timer: 0, edgeAt: 0 };
    }
    const h = Math.max(0, low.y);
    const w = Math.max(0.3, radius * 0.045);
    g.line.position.set(low.x, 0, low.z); g.line.scale.set(w, Math.max(0.01, low.y), w);
    g.capTop.position.set(low.x, low.y, low.z); g.capTop.scale.setScalar(w * 2.4);
    g.capBot.position.set(low.x, 0.05, low.z); g.capBot.scale.setScalar(w * 2.2);
    g.disc.position.set(low.x, 0.04, low.z); g.disc.scale.setScalar(radius * 1.25);
    g.ring.position.set(low.x, 0.05, low.z); g.ring.scale.setScalar(radius);
    g.world.set(low.x, h / 2, low.z);
    const onBed = h < 0.05;
    g.el.innerHTML = onBed
      ? `<span class="pg-sub">${texts.onBed}</span>`
      : `<span class="pg-num">${h.toFixed(1)}</span><span class="pg-unit">mm</span><span class="pg-sub">${texts.above}</span>`;
    if (opts.limited) g.el.innerHTML += `<span class="pg-limit">${texts.limit}</span>`;
    g.el.classList.toggle('limit', !!opts.limited);
    g.el.classList.toggle('on-bed', onBed);
    g.line.visible = g.capTop.visible = !onBed;
    g.group.visible = true;
    { const bh = this.bedDims || { x: 220, z: 220 }; this._showBedFrame(true, [minZ + bh.z / 2, bh.z / 2 - maxZ, minX + bh.x / 2, bh.x / 2 - maxX], Math.max(8, maxY)); }
    g.el.classList.add('show');
    this._seeThrough(true, parts, vertexShell, opts);
    clearTimeout(g.timer);
    g.timer = setTimeout(() => {
      g.el.classList.remove('show'); g.group.visible = false;
      this._showBedFrame(false);
      this._seeThrough(false);
      this.requestRender();
    }, 1800);
    this.requestRender();
  }

  /**
   * Bed edge feedback while parts move: a fine outline of the bed, the edge a part approaches glows softly (stronger the closer),
   * and when a part is pushed against an edge an upright grid (like the bed grid) rises there and the part stops.
   * d = distances [zMin, zMax, xMin, xMax] of the moved group to the four edges in mm; objH = top of the moved group (the grid is as tall as the object).
   */
  _showBedFrame(on, d = null, objH = 30) {
    const dims = this.bedDims || { x: 220, z: 220 };
    let f = this._bedFrame;
    if (on && (!f || f.hx !== dims.x / 2 || f.hz !== dims.z / 2)) {
      if (f) { cancelAnimationFrame(f.raf); this.scene.remove(f.group); f.group.traverse((o) => { o.geometry && o.geometry.dispose(); o.material && (o.material.map && o.material.map !== f.baseTex && o.material.map.dispose(), o.material.dispose()); }); }
      const hx = dims.x / 2, hz = dims.z / 2, T = 0.9, CELL = 10;
      const group = new THREE.Group();
      // one grid cell, line on the left and bottom edge, repeated every 10 mm like the bed grid
      const cv = document.createElement('canvas'); cv.width = cv.height = 64;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 62, 64, 2); cx.fillRect(0, 0, 2, 64);
      const baseTex = new THREE.CanvasTexture(cv); baseTex.wrapS = baseTex.wrapT = THREE.RepeatWrapping; baseTex.anisotropy = 4;
      const walls = [], strips = [], meshes = [];
      const add = (w, x, z, ry, sw, sd, sx, sz) => {
        const tex = baseTex.clone(); tex.needsUpdate = true; tex.repeat.set(w / CELL, 3);
        const wm = new THREE.MeshBasicMaterial({ map: tex, color: 0x38bdf8, transparent: true, side: THREE.DoubleSide, depthWrite: false, opacity: 0 });
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, 1).translate(0, 0.5, 0), wm); m.position.set(x, 0, z); m.rotation.y = ry; m.renderOrder = 3; m.scale.y = 1; group.add(m);
        const sm = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, depthTest: false, opacity: 0 });
        const st = new THREE.Mesh(new THREE.PlaneGeometry(sw, sd).rotateX(-Math.PI / 2), sm); st.position.set(sx, 0.12, sz); st.renderOrder = 998; group.add(st);
        walls.push(wm); strips.push(sm); meshes.push(m);
      };
      add(2 * hx, 0, -hz, 0, 2 * hx + 2 * T, T, 0, -hz - T / 2);        // z min
      add(2 * hx, 0, hz, 0, 2 * hx + 2 * T, T, 0, hz + T / 2);          // z max
      add(2 * hz, -hx, 0, Math.PI / 2, T, 2 * hz, -hx - T / 2, 0);      // x min
      add(2 * hz, hx, 0, Math.PI / 2, T, 2 * hz, hx + T / 2, 0);        // x max
      group.visible = false;
      this.scene.add(group);
      f = this._bedFrame = { group, walls, strips, meshes, baseTex, objH: 30, hx, hz, op: [0, 0, 0, 0], gop: [0, 0, 0, 0], target: [0, 0, 0, 0], gtarget: [0, 0, 0, 0], raf: 0 };
    }
    if (!f) return;
    f.objH = objH;
    const near = (dist) => (dist === undefined || dist === null) ? 0 : Math.max(0, Math.min(1, 1 - dist / 30));
    f.target = on ? [0, 1, 2, 3].map((i) => 0.18 + 0.82 * near(d && d[i])) : [0, 0, 0, 0];
    f.gtarget = on ? [0, 1, 2, 3].map((i) => (d && d[i] !== undefined && d[i] < 0.6 ? 1 : 0)) : [0, 0, 0, 0];
    if (on) f.group.visible = true;
    const amber = new THREE.Color(0xfbbf24), blue = new THREE.Color(0x38bdf8);
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    cancelAnimationFrame(f.raf);
    const step = (cur, tgt, rate) => { const diff = tgt - cur; return reduce || Math.abs(diff) < 0.01 ? tgt : cur + diff * rate; };
    const tick = () => {
      let busy = false;
      for (let i = 0; i < 4; i++) {
        f.op[i] = step(f.op[i], f.target[i], on ? 0.22 : 0.1);
        f.gop[i] = step(f.gop[i], f.gtarget[i], f.gtarget[i] ? 0.16 : 0.08);
        if (f.op[i] !== f.target[i] || f.gop[i] !== f.gtarget[i]) busy = true;
        const k = Math.max(0, (f.op[i] - 0.18) / 0.82);
        const c = blue.clone().lerp(amber, k);
        f.strips[i].color.copy(c); f.strips[i].opacity = Math.min(1, f.op[i] * 0.9);
        const gp = f.gop[i], ease = 1 - Math.pow(1 - gp, 3);
        f.walls[i].color.copy(amber); f.walls[i].opacity = ease * 0.85;
        const hgt = Math.max(0.5, f.objH * (0.2 + 0.8 * ease)); f.meshes[i].scale.y = hgt; f.walls[i].map.repeat.y = hgt / 10; f.meshes[i].visible = gp > 0.005;
      }
      this.requestRender();
      if (busy) f.raf = requestAnimationFrame(tick);
      else if (!on) f.group.visible = false;
    };
    f.raf = requestAnimationFrame(tick);
  }

  /**
   * Parts slightly see-through with crisp edges while they are being moved. The edges of the moving parts are built once and
   * then shifted with the drag (no lag); the others stay put. opts.rebuild = rebuild from the current geometry,
   * opts.delta = [dx,dy,dz] mesh-local shift of the moving parts since the last call. Skipped on huge models.
   */
  _seeThrough(on, parts, vertexShell, opts = {}) {
    const st = this._shellState, mat = this.materials.shell;
    if (!on) {
      cancelAnimationFrame(this._stFade);
      const from = mat.opacity, t0 = performance.now();
      const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      const done = () => { mat.opacity = 1; mat.transparent = false; mat.depthWrite = true; mat.needsUpdate = true; this._removeEdges(); this.requestRender(); };
      if (reduce) { done(); return; }
      const tick = (now) => {
        const k = Math.min(1, (now - t0) / 450);
        mat.opacity = from + (1 - from) * k; this.requestRender();
        if (k < 1) this._stFade = requestAnimationFrame(tick); else done();
      };
      this._stFade = requestAnimationFrame(tick);
      return;
    }
    cancelAnimationFrame(this._stFade);
    if (!mat.transparent) { mat.transparent = true; mat.depthWrite = false; mat.needsUpdate = true; }
    mat.opacity = 0.5;
    if (!st) return;
    if (this._edges && !opts.rebuild && this._edges.mesh === st.mesh) {
      if (opts.delta && this._edges.moving) this._edges.moving.position.add(new THREE.Vector3(opts.delta[0], opts.delta[1], opts.delta[2]));
      return;
    }
    this._removeEdges();
    const geo = st.geometry, pos = geo.getAttribute('position'), idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    if (triCount > 120000) return; // edges of huge models would stall the drag
    const mv = [], rest = [];
    for (let t = 0; t < triCount; t++) {
      const a = idx ? idx.getX(3 * t) : 3 * t;
      const moving = !parts || parts.has(vertexShell[a]);
      if (!moving && triCount > 20000) continue; // big model: only the moved parts
      const out = moving ? mv : rest;
      for (let k = 0; k < 3; k++) { const vi = idx ? idx.getX(3 * t + k) : 3 * t + k; out.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi)); }
    }
    const color = document.documentElement.dataset.theme === 'light' ? 0x0f172a : 0xf1f5f9;
    const make = (arr) => {
      if (!arr.length) return null;
      const sub = new THREE.BufferGeometry(); sub.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const eg = new THREE.EdgesGeometry(sub, 28); sub.dispose();
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
      lines.renderOrder = 5; st.mesh.add(lines); return lines;
    };
    this._edges = { mesh: st.mesh, moving: make(mv), still: make(rest) };
  }

  _removeEdges() {
    if (!this._edges) return;
    for (const l of [this._edges.moving, this._edges.still]) {
      if (!l) continue;
      l.parent && l.parent.remove(l); l.geometry.dispose(); l.material.dispose();
    }
    this._edges = null;
  }

  _placePartGuide() {
    const g = this._guide;
    if (!g || !g.el.classList.contains('show')) return;
    const v = g.world.clone().project(this.camera);
    const w = this.container.clientWidth, hh = this.container.clientHeight;
    const visible = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
    g.el.style.display = visible ? '' : 'none';
    if (visible) g.el.style.transform = `translate(18px, -50%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * hh}px)`;
  }

  /**
   * Drag selected parts with the mouse / finger. Active only while opts.isActive() is true; a drag that starts on a selected
   * part moves it (orbit stays off during the drag), anything else orbits as usual.
   * opts: { isActive, getSelected():Set, getTriangleShell():Int32Array, getMode():'plane'|'height',
   *         onStart(), onMove(dx,dy,dz) in mesh-local units, onEnd() }
   */
  enablePartDrag(opts) {
    const el = this.renderer.domElement;
    if (this._partDrag) el.removeEventListener('pointerdown', this._partDrag.down, true);
    const ray = new THREE.Raycaster();
    const plane = new THREE.Plane(), hitW = new THREE.Vector3(), lastL = new THREE.Vector3(), curL = new THREE.Vector3();
    let drag = null;
    const toRay = (e) => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    };
    const end = (e) => {
      if (!drag) return;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      try { el.releasePointerCapture(drag.id); } catch (_) { /* already released */ }
      if (this.controls && this._partDragLock) { this.controls.enabled = true; this._partDragLock = false; } // never leave the view locked
      el.style.cursor = '';
      const moved = drag.moved;
      drag = null;
      if (moved) opts.onEnd();
    };
    const move = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      toRay(e);
      if (!ray.ray.intersectPlane(plane, hitW)) return;
      const mesh = this._shellState && this._shellState.mesh;
      if (!mesh) { end(); return; }
      curL.copy(hitW); mesh.worldToLocal(curL);
      let dx = curL.x - lastL.x, dy = curL.y - lastL.y, dz = curL.z - lastL.z;
      if (drag.mode === 'plane') dy = 0; else { dx = 0; dz = 0; }
      if (!dx && !dy && !dz) return;
      if (!drag.moved) { drag.moved = true; opts.onStart(); }
      lastL.copy(curL);
      opts.onMove(dx, dy, dz);
    };
    const down = (e) => {
      const st = this._shellState;
      if (!opts.isActive() || !st || e.button > 0 || !e.isPrimary) return;
      toRay(e);
      const hit = ray.intersectObject(st.mesh, false)[0];
      if (!hit || hit.faceIndex == null) return;
      const part = opts.getTriangleShell()[hit.faceIndex];
      if (part === undefined || !opts.getSelected().has(part)) return;
      if (drag) end(); // a drag whose pointerup got lost
      e.stopImmediatePropagation(); // keep OrbitControls out of this gesture
      e.preventDefault();
      const mode = e.shiftKey ? (opts.getMode() === 'plane' ? 'height' : 'plane') : opts.getMode();
      if (mode === 'plane') plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), hit.point);
      else {
        // vertical plane facing the camera (horizontal view direction), so moving the pointer up/down changes the height
        const dir = this.camera.getWorldDirection(new THREE.Vector3()); dir.y = 0;
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        plane.setFromNormalAndCoplanarPoint(dir.normalize().negate(), hit.point);
      }
      lastL.copy(hit.point); st.mesh.worldToLocal(lastL);
      drag = { id: e.pointerId, mode, moved: false };
      if (this.controls) { this.controls.enabled = false; this._partDragLock = true; }
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* not capturable */ }
      el.style.cursor = 'grabbing';
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    };
    // safety net: whatever ends the gesture (focus loss, lost capture, language switch), the view gets unlocked again
    const safety = () => { if (drag) end(); else if (this._partDragLock) { if (this.controls) this.controls.enabled = true; this._partDragLock = false; } };
    if (this._partDragSafety) { window.removeEventListener('blur', this._partDragSafety); window.removeEventListener('pointerup', this._partDragSafety, true); window.removeEventListener('pointercancel', this._partDragSafety, true); el.removeEventListener('lostpointercapture', this._partDragSafety); }
    this._partDragSafety = safety;
    window.addEventListener('blur', safety);
    window.addEventListener('pointerup', safety, true);
    window.addEventListener('pointercancel', safety, true);
    el.addEventListener('lostpointercapture', safety);
    // a fresh press on the canvas always starts with a free view unless a part drag takes it over
    el.addEventListener('pointerdown', () => { if (!drag && this._partDragLock) { if (this.controls) this.controls.enabled = true; this._partDragLock = false; } }, true);
    el.addEventListener('pointerdown', down, true);
    this._partDrag = { down };
  }

  /** Call after parts were moved in place: refresh bounds and redraw. */
  notifyGeometryMoved(geometry) {
    const pos = geometry.getAttribute('position'); pos.needsUpdate = true;
    const n = geometry.getAttribute('normal'); if (n) n.needsUpdate = true;
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    this.requestRender();
  }

  clearOverhangHighlights() {
    while (this.overhangGroup.children.length > 0) {
      const child = this.overhangGroup.children[0];
      this.overhangGroup.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
    this.overhangMesh = null;
    this.requestRender();
  }

  /**
   * Switch viewport rendering mode
   * @param {'original'|'repaired'|'split'} mode
   */
  switchViewMode(mode) {
    this.activeMeshType = mode;

    if (this.originalMesh) {
      this.originalMesh.visible = false;
      this.originalMesh.position.set(0, 0, 0);
    }
    if (this.repairedMesh) {
      this.repairedMesh.visible = false;
      this.repairedMesh.position.set(0, 0, 0);
    }
    this.errorLinesGroup.position.set(0, 0, 0);
    this.overhangGroup.position.set(0, 0, 0);

    if (mode === 'original' && this.originalMesh) {
      this.originalMesh.visible = true;
      this.errorLinesGroup.visible = this.showErrors;
      if (this.overhangGroup.parent !== this.originalMesh) {
        this.originalMesh.add(this.overhangGroup);
      }
    } else if (mode === 'repaired' && this.repairedMesh) {
      this.repairedMesh.visible = true;
      this.errorLinesGroup.visible = false;
      if (this.overhangGroup.parent !== this.repairedMesh) {
        this.repairedMesh.add(this.overhangGroup);
      }
    } else if (mode === 'split' && this.originalMesh && this.repairedMesh) {
      this.originalMesh.visible = true;
      this.repairedMesh.visible = true;

      // Position side by side based on bounding box
      this.originalMesh.geometry.computeBoundingBox();
      const width = this.originalMesh.geometry.boundingBox.max.x - this.originalMesh.geometry.boundingBox.min.x;
      const offset = Math.max(40, width * 0.75);

      this.originalMesh.position.x = -offset;
      this.repairedMesh.position.x = offset;
      this.errorLinesGroup.visible = this.showErrors;
    }

    if (this._modelHidden) {
      if (this.originalMesh) this.originalMesh.visible = false;
      if (this.repairedMesh) this.repairedMesh.visible = false;
    }
    this.overhangGroup.visible = this.showOverhangs;
    this.holeGroup.visible = (mode === 'original' || mode === 'split');
    if (this.patchOverlay) this.patchOverlay.visible = this.showPatches;
    this.requestRender();
  }

  /**
   * Hole markers on the original mesh: a translucent preview of the patch, a contour with dots (thick enough to see),
   * and a number label per hole. Everything is a handful of draw calls however many holes there are.
   * @param {Array<{id:number, loop:Float32Array, centroid:number[]}>} holes loop = flat xyz of the boundary in order
   * @param {Set<number>} selected ids that will be filled
   * @param {Set<number>} [bores] ids that will be cut out again afterwards
   */
  setHoleContours(holes, selected, bores = null) {
    this.clearHoleContours();
    if (!holes.length) return;
    let loopVerts = 0;
    for (const h of holes) loopVerts += h.loop.length / 3;
    const lineVerts = loopVerts * 2, fanVerts = loopVerts + holes.length;
    const linePos = new Float32Array(lineVerts * 3), fanPos = new Float32Array(fanVerts * 3), dotPos = new Float32Array(loopVerts * 3);
    const fanIdx = new Uint32Array(loopVerts * 3);
    this._holeRanges = new Map();   // id -> { line:[start,count], fan:[start,count], dot:[start,count], tri:[start,count] }
    this._holeTriOwner = [];
    let lo = 0, fo = 0, dso = 0, io = 0, fv = 0, dv = 0, lv = 0;
    for (const h of holes) {
      const n = h.loop.length / 3;
      const fanStart = fv, centre = fanStart + n, triStart = io / 3;
      for (let k = 0; k < n; k++) {
        const a = 3 * k, b = 3 * ((k + 1) % n);
        linePos.set([h.loop[a], h.loop[a + 1], h.loop[a + 2], h.loop[b], h.loop[b + 1], h.loop[b + 2]], lo); lo += 6;
        fanPos.set([h.loop[a], h.loop[a + 1], h.loop[a + 2]], fo); fo += 3;
        dotPos.set([h.loop[a], h.loop[a + 1], h.loop[a + 2]], dso); dso += 3;
        fanIdx[io++] = centre; fanIdx[io++] = fanStart + k; fanIdx[io++] = fanStart + (k + 1) % n;
        this._holeTriOwner.push(h.id);
      }
      fanPos.set(h.centroid, fo); fo += 3;
      this._holeRanges.set(h.id, { line: [lv, n * 2], fan: [fanStart, n + 1], dot: [dv, n] });
      lv += n * 2; fv += n + 1; dv += n;
    }
    const mkAttr = (arr) => new THREE.BufferAttribute(arr, 3);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', mkAttr(linePos)); lineGeo.setAttribute('color', mkAttr(new Float32Array(lineVerts * 3)));
    const fanGeo = new THREE.BufferGeometry();
    fanGeo.setAttribute('position', mkAttr(fanPos)); fanGeo.setAttribute('color', mkAttr(new Float32Array(fanVerts * 3)));
    fanGeo.setIndex(new THREE.BufferAttribute(fanIdx, 1));
    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute('position', mkAttr(dotPos)); dotGeo.setAttribute('color', mkAttr(new Float32Array(loopVerts * 3)));
    this._holeLines = new THREE.LineSegments(lineGeo, this.materials.holeLines);
    this._holeFan = new THREE.Mesh(fanGeo, this.materials.holeFan);
    this._holeDots = new THREE.Points(dotGeo, this.materials.holeDots);
    for (const o of [this._holeFan, this._holeLines, this._holeDots]) { o.frustumCulled = false; this.holeGroup.add(o); }
    this._holeFan.renderOrder = 8; this._holeLines.renderOrder = 10; this._holeDots.renderOrder = 11;

    // Number labels (HTML overlay, same mechanism as the part numbers)
    if (!this._holeLabelLayer) {
      this._holeLabelLayer = document.createElement('div');
      this._holeLabelLayer.className = 'shell-label-layer';
      this._holeLabelLayer.setAttribute('aria-hidden', 'true');
      this.container.appendChild(this._holeLabelLayer);
    }
    this._holeLabels = holes.map((h) => {
      const el = document.createElement('span');
      el.className = 'shell-label hole-label';
      el.textContent = String(h.id + 1);
      this._holeLabelLayer.appendChild(el);
      return { el, id: h.id, local: new THREE.Vector3(h.centroid[0], h.centroid[1], h.centroid[2]) };
    });
    this.setHoleHover(null, selected, bores);
  }

  /** Recolour markers (selection / bore / hover) without rebuilding geometry. */
  setHoleHover(hoverId = null, selected = null, bores = null) {
    if (!this._holeLines || !this._holeRanges) return;
    const SEL = [0.96, 0.62, 0.04], OFF = [0.45, 0.5, 0.58], HOV = [1, 1, 1], BORE = [0.13, 0.83, 0.93];
    const cLine = this._holeLines.geometry.getAttribute('color'), cFan = this._holeFan.geometry.getAttribute('color'), cDot = this._holeDots.geometry.getAttribute('color');
    for (const [id, r] of this._holeRanges) {
      const c = id === hoverId ? HOV : (selected && selected.has(id) ? (bores && bores.has(id) ? BORE : SEL) : OFF);
      for (let v = r.line[0]; v < r.line[0] + r.line[1]; v++) cLine.setXYZ(v, c[0], c[1], c[2]);
      for (let v = r.fan[0]; v < r.fan[0] + r.fan[1]; v++) cFan.setXYZ(v, c[0], c[1], c[2]);
      for (let v = r.dot[0]; v < r.dot[0] + r.dot[1]; v++) cDot.setXYZ(v, c[0], c[1], c[2]);
    }
    cLine.needsUpdate = cFan.needsUpdate = cDot.needsUpdate = true;
    for (const l of this._holeLabels || []) {
      l.el.classList.toggle('selected', !!(selected && selected.has(l.id)));
      l.el.classList.toggle('bore', !!(bores && bores.has(l.id)));
      l.el.classList.toggle('hover', l.id === hoverId);
    }
    this.requestRender();
  }

  clearHoleContours() {
    for (const k of ['_holeLines', '_holeFan', '_holeDots']) {
      if (this[k]) { this.holeGroup.remove(this[k]); this[k].geometry.dispose(); this[k] = null; }
    }
    this._holeRanges = null;
    this._holeTriOwner = null;
    if (this._holeLabelLayer) this._holeLabelLayer.textContent = '';
    this._holeLabels = [];
    this.requestRender?.();
  }

  _updateHoleLabels() {
    if (!this._holeLabels || !this._holeLabels.length || !this.originalMesh) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const v = new THREE.Vector3();
    for (const l of this._holeLabels) {
      v.copy(l.local);
      this.originalMesh.localToWorld(v);
      v.project(this.camera);
      const visible = this.holeGroup.visible && v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      l.el.style.display = visible ? '' : 'none';
      if (visible) l.el.style.transform = `translate(-50%, -50%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
    }
  }

  /** Tapping a hole's marker in the 3D view reports its id (a drag is orbiting and ignored). */
  enableHolePicking(callback) {
    const el = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    let sx = 0, sy = 0, t0 = 0;
    el.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; t0 = performance.now(); });
    el.addEventListener('pointerup', (e) => {
      if (!this._holeFan || this._surfacePick || !this.holeGroup.visible) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 5 || performance.now() - t0 > 600) return;
      const rect = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), this.camera);
      const hit = ray.intersectObject(this._holeFan, false)[0];
      if (!hit || hit.faceIndex == null) return;
      const body = this.originalMesh && this.originalMesh.visible ? ray.intersectObject(this.originalMesh, false)[0] : null;
      if (body && body.distance < hit.distance - 1e-3) return; // the model is in front of this hole
      const id = this._holeTriOwner[hit.faceIndex];
      if (id !== undefined) callback(id);
    });
  }

  /**
   * Orange overlay for triangles created by hole filling. Shares the position attribute of the repaired mesh,
   * so in-place transforms (drop to bed, centre) keep it aligned.
   */
  setPatchOverlay(geometry) {
    this.clearPatchOverlay();
    if (!this.repairedMesh || !geometry.patchVertexIndex || !geometry.patchVertexIndex.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', geometry.getAttribute('position'));
    geo.setIndex(new THREE.BufferAttribute(geometry.patchVertexIndex, 1));
    this.patchOverlay = new THREE.Mesh(geo, this.materials.patch);
    this.patchOverlay.renderOrder = 5;
    this.patchOverlay.visible = this.showPatches;
    this.repairedMesh.add(this.patchOverlay);
  }

  clearPatchOverlay() {
    if (this.patchOverlay) {
      this.patchOverlay.parent?.remove(this.patchOverlay);
      this.patchOverlay.geometry.dispose(); // shared attribute stays alive, only the index is freed
      this.patchOverlay = null;
    }
  }

  setShowPatches(on) {
    this.showPatches = !!on;
    if (this.patchOverlay) this.patchOverlay.visible = this.showPatches;
    this.requestRender();
  }

  hasPatches() { return !!this.patchOverlay; }

  /**
   * Result overlay of a check, attached to the mesh it was computed for.
   * @param {'original'|'repaired'} target
   * @param {{positions:Float32Array, indices:Uint32Array, colors?:Float32Array, lines?:Float32Array}} data
   *   colors = per-vertex rgb (heat map); without colors the given triangles are drawn solid red; lines = segment pairs (xyz xyz ...)
   */
  setCheckOverlay(target, data) {
    this.clearCheckOverlay();
    const parent = target === 'repaired' ? this.repairedMesh : this.originalMesh;
    if (!parent) return;
    const group = new THREE.Group();
    if (data.indices && data.indices.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      if (data.colors) geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
      if (data.colors) {
        if (data.normals) geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
        else geo.computeVertexNormals();
      }
      const poly = { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 };
      // Heat map is lit like the model so the shape stays readable; plain highlights stay unlit red
      const mat = data.colors
        ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide, ...poly })
        : new THREE.MeshBasicMaterial({ color: data.color ?? 0xff1744, side: THREE.DoubleSide, ...poly });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 6;
      group.add(mesh);
    }
    if (data.lines && data.lines.length) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(data.lines, 3));
      const ln = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
      ln.renderOrder = 11; ln.frustumCulled = false;
      group.add(ln);
    }
    // A full-coverage heat map replaces the surface: stop drawing the base mesh underneath (halves the GPU work)
    if (data.colors && parent.material) { parent.material.visible = false; this._hiddenMaterial = parent.material; }
    parent.add(group);
    this.checkGroup = group;
    this.requestRender();
  }

  /**
   * One-shot "click on the surface" mode. callback receives { point:[x,y,z], normal:[x,y,z] } in the mesh's local space
   * (face normal as stored in the winding) or null when the tap missed the model. Call again or disableSurfacePick() to cancel.
   */
  enableSurfacePick(callback) {
    this.disableSurfacePick();
    const el = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    let sx = 0, sy = 0, t0 = 0;
    const down = (e) => { sx = e.clientX; sy = e.clientY; t0 = performance.now(); };
    const up = (e) => {
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 5 || performance.now() - t0 > 600) return; // a drag is orbiting, not a pick
      const rect = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), this.camera);
      const targets = [this.originalMesh, this.repairedMesh].filter((m) => m && m.visible);
      const hit = ray.intersectObjects(targets, false)[0];
      this.disableSurfacePick();
      if (!hit || !hit.face) { callback(null); return; }
      const local = hit.object.worldToLocal(hit.point.clone());
      callback({ point: [local.x, local.y, local.z], normal: [hit.face.normal.x, hit.face.normal.y, hit.face.normal.z] });
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.style.cursor = 'crosshair';
    this._surfacePick = { down, up };
  }

  disableSurfacePick() {
    if (!this._surfacePick) return;
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this._surfacePick.down);
    el.removeEventListener('pointerup', this._surfacePick.up);
    el.style.cursor = '';
    this._surfacePick = null;
  }

  isSurfacePicking() { return !!this._surfacePick; }

  clearCheckOverlay() {
    if (this._hiddenMaterial) { this._hiddenMaterial.visible = true; this._hiddenMaterial = null; }
    if (!this.checkGroup) return;
    this.checkGroup.parent?.remove(this.checkGroup);
    this.checkGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material && o !== this.checkGroup) o.material.dispose(); });
    this.checkGroup = null;
    this.requestRender?.();
  }

  hasCheckOverlay() { return !!this.checkGroup; }

  /**
   * Toggle wireframe mode
   */
  toggleWireframe(enabled) {
    this.showWireframe = enabled !== undefined ? enabled : !this.showWireframe;
    this.materials.original.wireframe = this.showWireframe;
    this.materials.repaired.wireframe = this.showWireframe;
    this.requestRender();
  }

  /**
   * Toggle bed visibility
   */
  toggleBed(enabled) {
    this.showBed = enabled !== undefined ? enabled : !this.showBed;
    if (this.bedGrid) this.bedGrid.visible = this.showBed;
    this.requestRender();
  }

  /**
   * Toggle error highlights
   */
  toggleErrors(enabled) {
    this.showErrors = enabled !== undefined ? enabled : !this.showErrors;
    this.errorLinesGroup.visible = this.showErrors && this.activeMeshType !== 'repaired';
    this.requestRender();
  }

  /**
   * Toggle overhang highlights
   */
  toggleOverhangs(enabled) {
    this.showOverhangs = enabled !== undefined ? enabled : !this.showOverhangs;
    this.overhangGroup.visible = this.showOverhangs;
    if (this.showOverhangs && this.overhangMesh) { this.materials.overhangHeatmap.opacity = 0; this._fadeOverhangs(1, 600); }
    this.requestRender();
    return this.showOverhangs;
  }

  /**
   * Fit camera view to active object
   */
  fitCameraToMesh(mesh) {
    if (!mesh || !mesh.geometry) return;

    mesh.geometry.computeBoundingSphere();
    mesh.geometry.computeBoundingBox();
    const sphere = mesh.geometry.boundingSphere;
    if (!sphere) return;

    const radius = Math.max(sphere.radius, 18);
    const center = sphere.center.clone();
    center.applyMatrix4(mesh.matrixWorld);

    const fov = this.camera.fov * (Math.PI / 180);
    const distance = Math.abs(radius / Math.sin(fov / 2)) * 1.35;

    // Dynamically update near/far clipping planes and orbit max distance
    // based on model size. Fixed values (far=3000) caused clipping after
    // mm→inch scaling (×25.4) since large models need the camera much farther away.
    this.camera.near = Math.max(0.1, radius * 0.001);
    this.camera.far = distance * 10;
    this.controls.maxDistance = distance * 8;
    this.camera.updateProjectionMatrix();

    this.camera.position.set(center.x + distance * 0.75, center.y + distance * 0.65, center.z + distance * 0.95);
    this.controls.target.copy(center);
    this.camera.lookAt(center);
    this.controls.update();

    // Rescale the build bed grid if the model is larger than the current grid.
    // After mm→inch scaling (×25.4) the model can be thousands of mm wide,
    // making the fixed 220mm grid invisible. Grid stays ≥ 220mm but grows with model.
    const modelDiameter = radius * 2;
    if (modelDiameter > 220 * 0.8 && this.showBed && !this.bedDims) {
      const newSize = Math.ceil(modelDiameter * 1.4 / 10) * 10; // round to next 10mm
      if (!this._lastBedSize || Math.abs(newSize - this._lastBedSize) > 10) {
        this._lastBedSize = newSize;
        this.setupBuildBed(document.documentElement.getAttribute('data-theme') === 'light', newSize);
      }
    }

    this.requestRender();
  }

  /**
   * Reset camera preset (Isometric, Top, Front, Right)
   */
  setCameraPreset(preset) {
    const target = this.controls.target;
    const dist = this.camera.position.distanceTo(target);

    switch (preset) {
      case 'top':
        this.camera.position.set(target.x, target.y + dist, target.z + 0.001);
        break;
      case 'front':
        this.camera.position.set(target.x, target.y, target.z + dist);
        break;
      case 'right':
        this.camera.position.set(target.x + dist, target.y, target.z);
        break;
      case 'iso':
      default:
        this.camera.position.set(target.x + dist * 0.6, target.y + dist * 0.6, target.z + dist * 0.6);
        break;
    }
    this.camera.lookAt(target);
    this.controls.update();
    this.requestRender();
  }

  /**
   * Reset all viewport tools, highlights, camera and active modes to pristine default
   */
  resetViewportState() {
    this.showWireframe = false;
    this.materials.original.wireframe = false;
    this.materials.repaired.wireframe = false;

    this.showBed = true;
    if (this.bedGrid) this.bedGrid.visible = true;

    this.showErrors = true;
    this.errorLinesGroup.visible = true;

    this.showOverhangs = false;
    this.overhangGroup.visible = false;

    if (this.repairedMesh) {
      this.repairedMesh.remove(this.overhangGroup);
      this.scene.remove(this.repairedMesh);
      if (this.repairedMesh.geometry) {
        this.repairedMesh.geometry.dispose();
      }
      this.repairedMesh = null;
    }

    this.activeMeshType = 'original';
    this.clearOverhangHighlights();
    this.clearErrorHighlights();

    this.requestRender();
  }
}
