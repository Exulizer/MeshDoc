/**
 * app.js - Main Application Orchestrator & State Management
 * 100% Client-side processing for STL, OBJ, and 3MF files.
 * Fully Internationalized (German DE / English EN).
 */

import { perf } from './perf.js?v=2.0.0';
import * as THREE from 'three';
import { Viewport3D } from './viewer.js?v=2.0.0';
import { MeshAnalyzer } from './analyzer.js?v=2.0.0';
import { MeshRepairer } from './repair.js?v=2.0.0';
import { MeshExporter } from './exporter.js?v=2.0.0';
import { listHoles } from './holefill.js?v=2.0.0';
import { weldMesh } from './weld.js?v=2.0.0';
import { movePartsBy, keepInBed, rotateParts, dropPartsToBed, centerPartsOnBed, arrangeParts, splitVerticesByPart, resolveParts, dropUnassignedTriangles } from './partmove.js?v=2.0.0';
import { signedVolume, findPockets, levelPockets } from './pockets.js?v=2.0.0';
import { loopNormal, carveBores } from './bore.js?v=2.0.0';
import { voxelGrid, suggestVoxel, REMESH_MAX_CELLS } from './voxelremesh.js?v=2.0.0';
import { I18n } from './i18n.js?v=2.0.0';
import { loadJSZip } from './jszip-loader.js?v=2.0.0';

// Bedienelemente, die erst mit einem geladenen Modell Sinn ergeben
const MODEL_ONLY_CONTROLS = [
  '#exportButtonGroup button', '#mobileBottomSheet [data-click^="btnExport"]', '#mobileBottomSheet [data-action]',
  '#hudBtnDropToBed', '#hudBtnCenterBed', '#hudBtnRotateX', '#hudBtnRotateY', '#hudBtnRotateZ',
  '#toggleErrors', '#toggleWireframe', '#toggleOverhangs',
  '#btnScaleInchToMm', '#btnScaleMmToInch', '#overhangAngleInput', '#overhangAngleSlider', '#btnToggleOverhangOverlay',
  '#decimateInput', '#decimateRatio', '#btnDecimate', '#smoothIntensity', '#optProtectSharpEdges',
  '#btnQuickAutoRepairFromSmooth', '#btnSmoothMesh',
  '#segHoleMode button', '#holeSelAll', '#holeSelNone', '#holeMore', '#holeBoreDepth', '#optShowPatches',
  '#pocketMaxDepth', '#pocketMaxSize', '#btnPocketPick', '#btnPocketApply',
  '#btnCheckThickness', '#btnCheckIntersect', '#btnCheckClear', '#btnPartsInfoOpen'
];
// Zurücksetzen-Buttons steuert der bestehende Code (aktiv erst nach einer Änderung)
const MODEL_ONLY_STAY_OFF = ['#btnResetScale', '#btnResetDecimate', '#btnResetSmooth'];


class App {
  constructor() {
    this.viewer = null;
    this.currentFileName = 'model.stl';
    this.currentFileRawName = 'model';
    this.originalGeometry = null;
    this.baseFullDetailGeometry = null;
    this.repairedGeometry = null;
    this.activeAnalysis = null;
    this.currentFileSize = 0;
    this.hasAutoRepaired = false;
    this.rawLoadedGeometry = null;
    this.currentScaleFactor = 1.0;
    window.THREE = THREE;

    this.init();
  }

  setModelControls(on) {
    MODEL_ONLY_CONTROLS.forEach((s) => document.querySelectorAll(s).forEach((el) => {
      if (on) { if (el.dataset.needsModel) { delete el.dataset.needsModel; el.disabled = false; } }
      else if (!el.disabled) { el.disabled = true; el.dataset.needsModel = '1'; }
    }));
    if (!on) MODEL_ONLY_STAY_OFF.forEach((s) => document.querySelectorAll(s).forEach((el) => { el.disabled = true; }));
  }

  init() {
    this.setModelControls(false);
    // Initialize 3D Viewport
    const canvasContainer = document.getElementById('viewportWrapper');
    this.viewer = new Viewport3D(canvasContainer);
    this.viewer.enableShellPicking((i, e) => this.onShellPick(i, e), () => (this._shellCtx ? this._shellCtx.analysis.triangleShell : []));
    this.initActions();
    this.partMove = { on: false, mode: 'plane', step: 1 };
    this.viewer.enablePartDrag({
      isActive: () => !!(this.partMove.on && this.shellViewOn && this._shellCtx && !this._shellCtx.isOriginal),
      getSelected: () => this.selectedShells || new Set(),
      getTriangleShell: () => (this._shellCtx ? this._shellCtx.analysis.triangleShell : []),
      getMode: () => this.partMove.mode,
      onStart: () => { this.snapshotParts(); this.viewer.suspendOverhangs(); this.viewer._removeEdges(); },
      onMove: (dx, dy, dz) => {
        const g = this._shellCtx.geometry;
        const arr = g.getAttribute('position').array, vs = this.partState().vertexShell;
        movePartsBy(arr, vs, this.selectedShells, dx, dy, dz);
        const bed = this.bedHalf(), back = keepInBed(arr, vs, this.selectedShells, bed.x, bed.z); // never off the bed
        g.getAttribute('position').needsUpdate = true;
        this.showPartGuide({ delta: [dx + (back ? back[0] : 0), dy + (back ? back[1] : 0), dz + (back ? back[2] : 0)], limited: !!back });
        this.viewer.requestRender();
      },
      onEnd: () => this.afterPartEdit(),
    });

    this.initTheme();
    this.bindEvents();
    this.initHoleList();
    this.initChecks();
    this.initEcoButton();
    this.initPockets();
    // No demo on start: the visitor picks a sample model (or drops a file) on their own.
    // The repair pages do not contain the split UI, so the cut mode only starts on the split pages.
    if (document.documentElement.dataset.pageMode === 'split') {
      import('./splitmode.js?v=2.0.0').then(({ SplitMode }) => { this.splitMode = new SplitMode(this); this.splitMode.refresh(); });
    } else {
      this.initLazySplit();
    }
    this.initAgentTools();
  }

  initTheme() {
    const btnThemeToggle = document.getElementById('btnThemeToggle');
    // saved choice wins; otherwise follow the system setting (and do not store it until the visitor toggles the theme)
    const sys = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    let savedTheme = null;
    try { savedTheme = localStorage.getItem('mesh3d_theme'); } catch (e) { savedTheme = null; }
    this.applyTheme(savedTheme || sys, !savedTheme);

    if (btnThemeToggle) {
      btnThemeToggle.addEventListener('click', (e) => {
        e.preventDefault();
        const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
        const newTheme = currentTheme === 'light' ? 'dark' : 'light';
        this.applyTheme(newTheme);
      });
    }
  }

  applyTheme(theme, skipStore = false) {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      if (!skipStore) localStorage.setItem('mesh3d_theme', theme);
    } catch (e) {
      console.warn('LocalStorage not available for theme:', e);
    }

    if (this.viewer && typeof this.viewer.setTheme === 'function') {
      this.viewer.setTheme(theme);
    }

    const btn = document.getElementById('btnThemeToggle');
    if (btn) {
      const isLight = theme === 'light';
      const label = isLight ? (I18n.t('themeToggleDark') || 'Zu dunklem Design wechseln') : (I18n.t('themeToggleLight') || 'Zu hellem Design wechseln');
      btn.setAttribute('title', label);
      btn.setAttribute('aria-label', label);
    }
  }

  bindEvents() {
    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('fileInput');

    // Click on Dropzone triggers File Dialog
    if (dropzone && fileInput) {
      dropzone.addEventListener('click', (e) => {
        e.preventDefault();
        fileInput.click();
      });

      dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput.click();
        }
      });

      fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
          this.handleFiles(e.target.files);
          e.target.value = ''; // Reset input to allow re-uploading the same file
        }
      });
    }

    // Drag and drop events for dropzone
    if (dropzone) {
      ['dragenter', 'dragover'].forEach((eventName) => {
        dropzone.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('drag-over');
        });
      });

      ['dragleave', 'dragend'].forEach((eventName) => {
        dropzone.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.remove('drag-over');
        });
      });

      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');
        const files = e.dataTransfer.files;
        if (files && files.length > 0) {
          this.handleFiles(files);
        }
      });
    }

    // Global drag & drop on entire window
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        if (!e.target.closest('#dropzone')) {
          this.handleFiles(e.dataTransfer.files);
        }
      }
    });

    ['optCloseHoles', 'optFixNormals', 'optWeldVerts'].forEach((id) => document.getElementById(id)?.addEventListener('change', () => { if (this.originalGeometry) this.resetRepairButtons(); }));

    // Demo button: loads a sample without uploading anything
    const demoBtn = document.getElementById('btnLoadDemo');
    if (demoBtn) demoBtn.addEventListener('click', () => {
      const type = document.documentElement.dataset.pageMode === 'split' ? 'splitCube' : 'brokenCube';
      const sel = document.getElementById('sampleModelSelect');
      if (sel) sel.value = type;
      this.loadSampleModel(type);
    });

    // Sample Model Selector
    const sampleSelect = document.getElementById('sampleModelSelect');
    if (sampleSelect) {
      sampleSelect.addEventListener('change', (e) => {
        if (e.target.value) this.loadSampleModel(e.target.value);
      });
    }

    // View Mode Switcher (Desktop & Mobile Quick Action Bar)
    document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const mode = e.currentTarget.dataset.mode;
        document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.mode === mode);
        });
        this.viewer.switchViewMode(mode);
        this.currentMode = mode; // Bug 5 fix: keep currentMode in sync for recalculateOverhangs()

        // Update Diagnostics panel to reflect currently active view mode
        if (mode === 'original' && this.originalGeometry) {
          this.runAnalysis(this.originalGeometry, true);
        } else if (mode === 'repaired' && this.repairedGeometry) {
          this.runAnalysis(this.repairedGeometry, false);
        }
      });
    });

    // Mobile Bottom Sticky Action Bar Triggers
    document.getElementById('mobileBtnAutoRepair')?.addEventListener('click', () => this.runAutoRepair());

    // Viewport Controls
    document.getElementById('toggleWireframe')?.addEventListener('click', (e) => {
      e.currentTarget.classList.toggle('active');
      this.viewer.toggleWireframe();
    });

    document.getElementById('toggleBed')?.addEventListener('click', (e) => {
      e.currentTarget.classList.toggle('active');
      this.viewer.toggleBed();
    });

    document.getElementById('toggleErrors')?.addEventListener('click', (e) => {
      e.currentTarget.classList.toggle('active');
      this.viewer.toggleErrors();
    });

    // Overhang / Support 3D Highlight Toggle
    const toggleOverhangViewportBtn = document.getElementById('toggleOverhangs');
    const toggleOverhangDrawerBtn = document.getElementById('btnToggleOverhangOverlay');
    const onToggleOverhangs = () => this.toggleOverhangView();
    toggleOverhangViewportBtn?.addEventListener('click', onToggleOverhangs);
    toggleOverhangDrawerBtn?.addEventListener('click', onToggleOverhangs);

    document.getElementById('btnResetCamera')?.addEventListener('click', () => {
      this.viewer.setCameraPreset('iso');
    });

    // Sidebar Tabs (Reparatur & Export vs Geometrie)
    document.getElementById('tabBtnRepair')?.addEventListener('click', () => this.switchSidebarTab('repair'));
    document.getElementById('tabBtnGeometry')?.addEventListener('click', () => this.switchSidebarTab('geometry'));
    document.getElementById('tabBtnShells')?.addEventListener('click', () => this.switchSidebarTab('shells'));

    // Action Buttons (Sidebar & On-Screen 3D Viewport HUD)
    document.getElementById('btnAutoRepair')?.addEventListener('click', () => this.runAutoRepair());
    document.getElementById('btnCancelAutoRepair')?.addEventListener('click', () => this.cancelAutoRepair());
    document.getElementById('btnCancelScan')?.addEventListener('click', () => this.cancelAutoRepair());
    document.getElementById('btnDropToBed')?.addEventListener('click', () => this.runDropToBed());
    document.getElementById('hudBtnDropToBed')?.addEventListener('click', () => this.runDropToBed());
    document.getElementById('btnCenterBed')?.addEventListener('click', () => this.runCenterOnBed());
    document.getElementById('hudBtnCenterBed')?.addEventListener('click', () => this.runCenterOnBed());
    document.getElementById('btnRotateX')?.addEventListener('click', () => this.runRotate('x'));
    document.getElementById('hudBtnRotateX')?.addEventListener('click', () => this.runRotate('x'));
    document.getElementById('btnRotateY')?.addEventListener('click', () => this.runRotate('y'));
    document.getElementById('hudBtnRotateY')?.addEventListener('click', () => this.runRotate('y'));
    document.getElementById('btnRotateZ')?.addEventListener('click', () => this.runRotate('z'));
    document.getElementById('hudBtnRotateZ')?.addEventListener('click', () => this.runRotate('z'));

    // Scale & Unit Conversion Drawer
    const toggleScaleDrawer = document.getElementById('toggleScaleDrawer');
    const scaleDrawerContent = document.getElementById('scaleDrawerContent');
    if (toggleScaleDrawer && scaleDrawerContent) {
      toggleScaleDrawer.addEventListener('click', () => {
        const isOpen = scaleDrawerContent.style.display === 'flex';
        scaleDrawerContent.style.display = isOpen ? 'none' : 'flex';
        toggleScaleDrawer.classList.toggle('expanded', !isOpen);
        toggleScaleDrawer.setAttribute('aria-expanded', !isOpen ? 'true' : 'false');
      });
    }

    document.getElementById('btnScaleInchToMm')?.addEventListener('click', () => this.applyScale(25.4, 'inchToMm'));
    document.getElementById('btnScaleMmToInch')?.addEventListener('click', () => this.applyScale(1 / 25.4, 'mmToInch'));
    document.getElementById('btnResetScale')?.addEventListener('click', () => this.resetScale());

    // Overhang & Support Drawer
    const toggleOverhangDrawer = document.getElementById('toggleOverhangDrawer');
    const overhangDrawerContent = document.getElementById('overhangDrawerContent');
    if (toggleOverhangDrawer && overhangDrawerContent) {
      toggleOverhangDrawer.addEventListener('click', () => {
        const isOpen = overhangDrawerContent.style.display === 'flex';
        overhangDrawerContent.style.display = isOpen ? 'none' : 'flex';
        toggleOverhangDrawer.classList.toggle('expanded', !isOpen);
        toggleOverhangDrawer.setAttribute('aria-expanded', !isOpen ? 'true' : 'false');
      });
    }

    // Overhang Angle Slider & Number Input (2-Way Synchronized)
    const overhangSlider = document.getElementById('overhangAngleSlider');
    const overhangInput = document.getElementById('overhangAngleInput');
    const overhangVal = document.getElementById('overhangAngleValue');
    const syncOverhang = (rawVal) => {
      const angle = Math.min(85, Math.max(15, parseInt(rawVal, 10) || 45));
      if (overhangSlider) overhangSlider.value = angle;
      if (overhangInput) overhangInput.value = angle;
      if (overhangVal) overhangVal.textContent = `${angle}°`;
      this.recalculateOverhangs(angle);
    };
    overhangSlider?.addEventListener('input', (e) => syncOverhang(e.target.value));
    overhangInput?.addEventListener('input', (e) => syncOverhang(e.target.value));

    // Mobile Collapsible Section Cards (< 768px Accordions)
    document.querySelectorAll('.mobile-collapsible-header').forEach((header) => {
      const card = header.closest('.mobile-collapsible-card');
      const toggleCollapsible = () => {
        if (!card) return;
        // On desktop the metrics section stays open; the info sections (.info-collapsible) fold like on mobile
        if (window.innerWidth > 768 && !card.classList.contains('info-collapsible')) return;
        const isExpanded = card.classList.contains('is-expanded');
        card.classList.toggle('is-expanded', !isExpanded);
        header.setAttribute('aria-expanded', !isExpanded ? 'true' : 'false');
      };

      header.addEventListener('click', toggleCollapsible);
      header.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleCollapsible();
        }
      });
    });

    // Links such as #faq-section open the folded section they point to
    const openFromHash = () => {
      const target = location.hash ? document.querySelector(location.hash.replace(/[^#\w-]/g, '')) : null;
      const card = target && target.closest ? target.closest('.mobile-collapsible-card') : null;
      if (card && !card.classList.contains('is-expanded')) {
        card.classList.add('is-expanded');
        card.querySelector('.mobile-collapsible-header')?.setAttribute('aria-expanded', 'true');
        card.scrollIntoView({ block: 'start' });
      }
    };
    window.addEventListener('hashchange', openFromHash);
    openFromHash();

    document.getElementById('btnDecimate')?.addEventListener('click', () => this.runDecimation());
    document.getElementById('btnResetDecimate')?.addEventListener('click', () => this.resetDecimation());
    document.getElementById('btnSmoothMesh')?.addEventListener('click', () => this.runSmoothing());
    document.getElementById('btnResetSmooth')?.addEventListener('click', () => this.resetSmoothing());
    document.getElementById('btnQuickAutoRepairFromSmooth')?.addEventListener('click', () => {
      const alertEl = document.getElementById('smoothFeasibilityAlert');
      if (alertEl) alertEl.style.display = 'none';
      this.runAutoRepair();
    });

    // Decimation Slider & Number Input (2-Way Synchronized)
    const decimateSlider = document.getElementById('decimateRatio');
    const decimateInput = document.getElementById('decimateInput');
    const decimateVal = document.getElementById('decimateValue');
    const updateDecimate = (rawVal) => {
      const num = Math.min(90, Math.max(10, parseInt(rawVal, 10) || 50));
      if (decimateSlider) decimateSlider.value = num;
      if (decimateInput) decimateInput.value = num;
      const ratio = num / 100;
      const base = this.baseFullDetailGeometry || this.originalGeometry;
      const triCount = base ? Math.round(base.getAttribute('position').count / 3) : 0;
      const estTriangles = Math.max(24, Math.round(triCount * ratio));
      if (decimateVal) decimateVal.textContent = `${num}% (${estTriangles.toLocaleString()} ▲)`;
    };
    decimateSlider?.addEventListener('input', (e) => updateDecimate(e.target.value));
    decimateInput?.addEventListener('input', (e) => updateDecimate(e.target.value));
    this.updateDecimateSliderLabel = () => updateDecimate(decimateSlider ? decimateSlider.value : 50);

    // Smoothing Intensity Slider
    const smoothSlider = document.getElementById('smoothIntensity');
    const smoothVal = document.getElementById('smoothIntensityValue');
    const intensityNames = {
      1: () => I18n.t('levelLight'),
      2: () => I18n.t('levelMedium'),
      3: () => I18n.t('levelStrong'),
      4: () => I18n.t('levelUltra'),
    };
    smoothSlider?.addEventListener('input', (e) => {
      const fn = intensityNames[e.target.value];
      if (smoothVal && fn) smoothVal.textContent = fn();
    });

    // Material & Infill calculation triggers (2-Way Synchronized)
    const infillSlider = document.getElementById('infillSlider');
    const infillInput = document.getElementById('infillInput');
    const infillVal = document.getElementById('infillValue');
    const syncInfill = (rawVal) => {
      const num = Math.min(100, Math.max(0, parseInt(rawVal, 10) || 0));
      if (infillSlider) infillSlider.value = num;
      if (infillInput) infillInput.value = num;
      if (infillVal) infillVal.textContent = `${num}%`;
      this.updateMaterialMetrics();
    };
    document.getElementById('materialSelect')?.addEventListener('change', () => this.updateMaterialMetrics());
    infillSlider?.addEventListener('input', (e) => syncInfill(e.target.value));
    infillInput?.addEventListener('input', (e) => syncInfill(e.target.value));

    // Export Buttons
    document.getElementById('btnExportBinarySTL')?.addEventListener('click', () => this.exportModel('stl-binary'));
    document.getElementById('btnExportAsciiSTL')?.addEventListener('click', () => this.exportModel('stl-ascii'));
    document.getElementById('btnExport3MF')?.addEventListener('click', () => this.exportModel('3mf'));
    document.getElementById('objectSelect')?.addEventListener('change', (e) => this.selectObject3mf(e.target.value));
    document.getElementById('btnExportOBJ')?.addEventListener('click', () => this.exportModel('obj'));

    // Floating Back-To-Top Button
    this.setupBackToTop();

    // Floating Sticky Auto-Repair Bar
    this.setupStickyRepairBar();

    // Mobile Bottom Sheet Quick Tools
    this.setupMobileBottomSheet();

    // Mobile Dashboard Segmented Tabs (< 768px)
    this.setupMobileDashboardTabs();
  }

  /**
   * Setup Mobile Quick Controls Bottom Sheet with gesture handling & backdrop
   */
  setupMobileBottomSheet() {
    const sheet = document.getElementById('mobileBottomSheet');
    const backdrop = document.getElementById('mobileSheetBackdrop');
    const openBtn = document.getElementById('mobileBtnOpenTools');
    const closeBtn = document.getElementById('mobileSheetCloseBtn');
    const handleZone = document.getElementById('mobileSheetHandleZone');

    if (!sheet) return;

    const openSheet = () => {
      sheet.classList.add('active');
      if (backdrop) backdrop.classList.add('active');
      sheet.setAttribute('aria-hidden', 'false');
      sheet.removeAttribute('inert');
      if (openBtn) openBtn.setAttribute('aria-expanded', 'true');
      document.body.style.overflow = 'hidden';
    };

    const closeSheet = () => {
      sheet.classList.remove('active');
      sheet.style.transform = '';
      if (backdrop) backdrop.classList.remove('active');
      sheet.setAttribute('aria-hidden', 'true');
      sheet.setAttribute('inert', '');
      if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
      document.body.style.overflow = '';
    };

    openBtn?.addEventListener('click', openSheet);
    closeBtn?.addEventListener('click', closeSheet);
    backdrop?.addEventListener('click', closeSheet);
    // Close after an action so the result is visible in the viewer (the sheet covers it).
    sheet.addEventListener('click', (e) => { if (e.target.closest('[data-action]')) setTimeout(closeSheet, 120); });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && sheet.classList.contains('active')) {
        closeSheet();
      }
    });

    // Touch gesture drag handle to pull down and dismiss
    if (handleZone) {
      let startY = 0;
      let currentY = 0;
      let isDragging = false;

      handleZone.addEventListener('touchstart', (e) => {
        if (e.touches.length === 1) {
          startY = e.touches[0].clientY;
          currentY = startY;
          isDragging = true;
        }
      }, { passive: true });

      handleZone.addEventListener('touchmove', (e) => {
        if (!isDragging) return;
        currentY = e.touches[0].clientY;
        const deltaY = currentY - startY;
        if (deltaY > 0) {
          sheet.style.transform = `translateY(${deltaY}px)`;
        }
      }, { passive: true });

      const finishDrag = () => {
        if (!isDragging) return;
        isDragging = false;
        const deltaY = currentY - startY;
        sheet.style.transform = '';
        if (deltaY > 50) {
          closeSheet();
        }
      };

      handleZone.addEventListener('touchend', finishDrag, { passive: true });
      handleZone.addEventListener('touchcancel', finishDrag, { passive: true });
    }
  }

  /**
   * Setup sleek floating sticky Auto-Repair button when scrolling past the dashboard
   */
  setupStickyRepairBar() {
    const mainBtn = document.getElementById('btnAutoRepair');
    const stickyBtn = document.getElementById('btnStickyAutoRepair');
    const footer = document.querySelector('footer.app-footer');
    const mobileBar = document.getElementById('mobileStickyActionBar');

    // Clicking sticky repair button triggers main repair flow
    if (stickyBtn && mainBtn) {
      stickyBtn.addEventListener('click', () => {
        mainBtn.click();
      });
    }

    // Scroll & Intersection listener
    const updateStickyVisibility = () => {
      // Desktop floating button
      if (mainBtn && stickyBtn) {
        const mainRect = mainBtn.getBoundingClientRect();
        const isPastMain = mainRect.bottom < 40;

        let isNearFooter = false;
        if (footer) {
          const footerRect = footer.getBoundingClientRect();
          isNearFooter = footerRect.top < (window.innerHeight - 30);
        }

        if (isPastMain && !isNearFooter) {
          stickyBtn.classList.add('visible');
        } else {
          stickyBtn.classList.remove('visible');
        }
        document.body.classList.toggle('sticky-repair-on', isPastMain && !isNearFooter);
      }

      // Mobile sticky bar: hide when footer enters viewport (Bild 1 fix)
      if (mobileBar && footer) {
        const footerRect = footer.getBoundingClientRect();
        if (footerRect.top < window.innerHeight) {
          mobileBar.classList.add('hidden-at-footer');
        } else {
          mobileBar.classList.remove('hidden-at-footer');
        }
      }
    };

    window.addEventListener('scroll', updateStickyVisibility, { passive: true });
    window.addEventListener('resize', updateStickyVisibility, { passive: true });

    // IntersectionObserver on footer for instantaneous response
    if (footer && mobileBar && 'IntersectionObserver' in window) {
      const footerObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight) {
            mobileBar.classList.add('hidden-at-footer');
          } else {
            mobileBar.classList.remove('hidden-at-footer');
          }
        });
      }, { threshold: [0, 0.05, 0.1] });
      footerObserver.observe(footer);
    }
  }

  /**
   * Setup Mobile Dashboard Segmented Tabs (< 768px)
   * Switches between Model Diagnostics (left-sidebar) and Tools & Repair (right-sidebar)
   */
  setupMobileDashboardTabs() {
    const diagBtn = document.getElementById('mobileTabBtnDiag');
    const toolsBtn = document.getElementById('mobileTabBtnTools');
    const grid = document.querySelector('.dashboard-grid');

    if (!diagBtn || !toolsBtn || !grid) return;

    const showTab = (tab) => {
      if (tab === 'tools') {
        grid.classList.add('show-tools');
        toolsBtn.classList.add('active');
        toolsBtn.setAttribute('aria-selected', 'true');
        diagBtn.classList.remove('active');
        diagBtn.setAttribute('aria-selected', 'false');
      } else {
        grid.classList.remove('show-tools');
        diagBtn.classList.add('active');
        diagBtn.setAttribute('aria-selected', 'true');
        toolsBtn.classList.remove('active');
        toolsBtn.setAttribute('aria-selected', 'false');
      }
    };

    diagBtn.addEventListener('click', () => showTab('diag'));
    toolsBtn.addEventListener('click', () => showTab('tools'));
  }

  /**
   * Initialize Back-To-Top button with scroll listener
   */
  setupBackToTop() {
    const btn = document.getElementById('btnBackToTop');
    if (!btn) return;

    window.addEventListener('scroll', () => {
      if (window.pageYOffset > 260) {
        btn.classList.add('visible');
      } else {
        btn.classList.remove('visible');
      }
    }, { passive: true });

    btn.addEventListener('click', () => {
      this.scrollToTop(850);
    });
  }

  /**
   * Smooth scroll to top with custom Ease-In-Out cubic deceleration curve
   * (starts with slow acceleration, reaches smooth glide, and decelerates gently at the end)
   */
  scrollToTop(duration = 850) {
    const startPosition = window.pageYOffset || document.documentElement.scrollTop;
    if (startPosition <= 0) return;
    
    const startTime = performance.now();

    // Ease-In-Out Cubic easing function
    const easeInOutCubic = (t) => {
      return t < 0.5 
        ? 4 * t * t * t 
        : 1 - Math.pow(-2 * t + 2, 3) / 2;
    };

    const animateScroll = (currentTime) => {
      const elapsed = currentTime - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const ease = easeInOutCubic(progress);

      window.scrollTo(0, startPosition * (1 - ease));

      if (progress < 1) {
        requestAnimationFrame(animateScroll);
      }
    };

    requestAnimationFrame(animateScroll);
  }

  /**
   * Called by I18n when user switches language
   */
  onLanguageChange(lang) {
    // Keep the theme toggle label in the current language
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    const themeBtn = document.getElementById('btnThemeToggle');
    if (themeBtn) {
      const label = currentTheme === 'light' ? I18n.t('themeToggleDark') : I18n.t('themeToggleLight');
      themeBtn.setAttribute('title', label);
      themeBtn.setAttribute('aria-label', label);
    }

    const smoothSlider = document.getElementById('smoothIntensity');
    const smoothVal = document.getElementById('smoothIntensityValue');
    if (smoothSlider && smoothVal) {
      const intensityMap = {
        '1': I18n.t('levelLight'),
        '2': I18n.t('levelMedium'),
        '3': I18n.t('levelStrong'),
        '4': I18n.t('levelUltra')
      };
      smoothVal.textContent = intensityMap[smoothSlider.value] || I18n.t('levelMedium');
    }

    this.splitMode?.onLanguageChange();

    if (this.activeAnalysis) {
      const isOriginal = this.viewer.activeMeshType !== 'repaired';
      this.runAnalysis(isOriginal ? this.originalGeometry : this.repairedGeometry, isOriginal, true);
    }
  }

  /**
   * Process loaded local file
   * @param {FileList} files
   */
  /* ---------------- Loading overlay ---------------- */
  nextPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  }

  beginLoading({ title, name = '', steps = null, step = 0, desc = '', pct = null }) {
    const el = document.getElementById('viewerLoading');
    if (!el) return;
    this._loading = { title, name, steps, step, desc, pct, shownAt: performance.now() };
    el.classList.add('active');
    el.setAttribute('aria-hidden', 'false');
    this.renderLoading();
  }

  updateLoading(patch) {
    if (!this._loading) return;
    Object.assign(this._loading, patch);
    this.renderLoading();
  }

  renderLoading() {
    const L = this._loading;
    if (!L) return;
    const set = (id, text) => { const n = document.getElementById(id); if (n) n.textContent = text; };
    set('viewerLoadingTitle', L.title);
    set('viewerLoadingFile', L.name || '');
    set('viewerLoadingStep', L.desc || '');
    const stepsEl = document.getElementById('viewerLoadingSteps');
    if (stepsEl) {
      stepsEl.style.display = L.steps ? '' : 'none';
      stepsEl.innerHTML = L.steps ? L.steps.map((label, i) => `<span class="vl-step ${i < L.step ? 'done' : i === L.step ? 'active' : ''}"><i>${i < L.step ? '✓' : i + 1}</i>${label}</span>`).join('<span class="vl-sep"></span>') : '';
    }
    const bar = document.getElementById('viewerLoadingBar');
    if (bar) {
      bar.classList.toggle('indeterminate', L.pct === null);
      bar.style.width = L.pct === null ? '' : Math.max(3, Math.min(100, L.pct)) + '%';
    }
  }

  async endLoading(minMs = 350) {
    const L = this._loading;
    const el = document.getElementById('viewerLoading');
    if (!el) return;
    if (L) {
      const wait = minMs - (performance.now() - L.shownAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait)); // avoid a flash for tiny files
    }
    if (L && this._loading !== L) return; // a newer overlay (e.g. the split analysis) took over while we waited
    this._loading = null;
    el.classList.remove('active');
    el.setAttribute('aria-hidden', 'true');
  }

  /** Reads a file as ArrayBuffer and reports progress (0..100) */
  async readFileBuffer(file, onPct) {
    if (!file.stream || !file.size) return file.arrayBuffer();
    const reader = file.stream().getReader();
    const chunks = [];
    let got = 0;
    let last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      const now = performance.now();
      if (now - last > 50) { last = now; onPct(Math.round((got / file.size) * 100)); await this.nextPaint(); }
    }
    onPct(100);
    const out = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out.buffer;
  }

  async handleFiles(files) {
    if (!files || files.length === 0) return;
    const file = files[0];
    const fileName = file.name;
    const ext = fileName.split('.').pop().toLowerCase();

    this.showProgress(true);
    const steps = [I18n.t('loadingStepRead'), I18n.t('loadingStepParse'), I18n.t('loadingStepAnalyze')];
    this.beginLoading({
      title: I18n.t('loadingTitle'),
      name: `${fileName} · ${this.formatBytes(file.size)}`,
      steps, step: 0, desc: I18n.t('loadingDescRead', { pct: 0 }), pct: 0
    });
    await this.nextPaint();

    try {
      let geometry = null;
      if (!['stl', 'obj', '3mf'].includes(ext)) throw new Error(I18n.t(ext === 'step' || ext === 'stp' ? 'toastUnsupportedStep' : 'toastUnsupportedFormat', { ext }));

      const buffer = await this.readFileBuffer(file, (pct) => this.updateLoading({ pct, desc: I18n.t('loadingDescRead', { pct }) }));

      if (!buffer.byteLength) throw new Error(I18n.t('errEmptyFile'));
      const sig = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
      if (ext !== '3mf' && sig[0] === 0x50 && sig[1] === 0x4B && sig[2] === 3 && sig[3] === 4) throw new Error(I18n.t('errZipInside', { ext: '.' + ext }));

      this.updateLoading({ step: 1, pct: null, desc: I18n.t(ext === '3mf' ? 'loadingDescParse3mf' : 'loadingDescParse') });
      await this.nextPaint();
      if (ext === 'stl') {
        geometry = this.parseSTLBuffer(buffer);
      } else if (ext === 'obj') {
        geometry = this.parseOBJText(this.decodeTextBuffer(buffer));
      } else {
        geometry = await this.parse3MFBuffer(buffer);
      }

      if (!geometry || !geometry.getAttribute('position') || geometry.getAttribute('position').count === 0) {
        throw new Error(I18n.t('toastNoGeometry'));
      }

      const loadWarnings = geometry.userData?.loadWarnings || [];

      // STL and 3MF are Z-up (slicer convention). The viewer, bed and overhang analysis use Y as up,
      // so convert on import; exportModel() converts back. OBJ is treated as Y-up (Blender/Three default).
      if (ext === 'stl' || ext === '3mf') {
        geometry.rotateX(-Math.PI / 2);
      }
      const sourceObjects = geometry.userData?.sourceObjects || 0;
      // 3MF with several objects: remember them (copy of the merged mesh + ranges) so the user can pick one object at a time
      let objects3mf = null;
      if (ext === '3mf' && this._pending3mfObjects?.list?.length > 1 && geometry.index) {
        objects3mf = { list: this._pending3mfObjects.list, pos: geometry.getAttribute('position').array.slice(), idx: geometry.index.array.slice() };
      }
      this._pending3mfObjects = null;
      const projectData = ext === '3mf' ? this._pendingProject : null;
      this._pendingProject = null;

      this.updateLoading({ step: 2, pct: null, desc: I18n.t('loadingDescAnalyze') });
      await this.nextPaint();

      this.currentFileName = fileName;
      this.currentFileRawName = fileName.replace(/\.[^/.]+$/, '');
      this.currentFileSize = file.size;
      const sampleSelect = document.getElementById('sampleModelSelect');
      if (sampleSelect) sampleSelect.value = '';
      this.lastSourceObjects = sourceObjects;
      this.setOriginalModel(geometry, file.size);
      window.dispatchEvent(new CustomEvent('meshdoc:model-loaded'));
      this.setObjects3mf(objects3mf);
      if (projectData) setTimeout(async () => {
        try { const sm = this.splitMode || await this.ensureSplitMode?.(); sm?.openProject?.(projectData); } catch (err) { console.error('project open failed', err); this.showToast(I18n.t('prjOpenFail'), 'warning'); }
      }, 0);
      { const a = this.activeAnalysis, f = this.faultCount(a);
        this.showToast(a ? I18n.t(f ? 'toastLoadFacts' : 'toastLoadFactsClean', { fileName, tris: a.triangleCount.toLocaleString(), parts: a.shellCount, faults: f.toLocaleString() }) : I18n.t('toastLoadSuccess', { fileName }), 'success'); }
      loadWarnings.forEach(([key, vars]) => this.showToast(I18n.t(key, vars), 'warning'));
      if (sourceObjects > 1) {
        this.showToast(I18n.t('toastShells3mf', { count: sourceObjects }), 'info');
      }
      this.lastSourceObjects = 0;
    } catch (err) {
      console.error(err);
      this.showToast(err.message, 'error');
    } finally {
      this.showProgress(false);
      await this.endLoading();
    }
  }

  /**
   * Native 100% Client-side STL parser (Binary and ASCII) with auto-detection & fallback
   * @param {ArrayBuffer} buffer
   * @returns {THREE.BufferGeometry}
   */
  parseSTLBuffer(buffer) {
    if (!buffer || buffer.byteLength < 84 || this.utf16Kind(buffer)) {
      return this.parseAsciiSTL(this.decodeTextBuffer(buffer || new ArrayBuffer(0)));
    }

    const dataView = new DataView(buffer);
    const faceCount = dataView.getUint32(80, true);
    const expectedSize = 84 + faceCount * 50;

    // Check if explicitly ASCII
    const headerBytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512));
    const headerStr = new TextDecoder('utf-8', { fatal: false }).decode(headerBytes).toLowerCase();
    const isExplicitAscii = headerStr.includes('solid') && (headerStr.includes('facet') || headerStr.includes('outer loop'));

    const isBinary = !isExplicitAscii && (buffer.byteLength >= expectedSize || (faceCount > 0 && Math.abs(buffer.byteLength - expectedSize) <= 1024));

    if (isBinary) {
      const bin = this.readBinarySTL(dataView, faceCount, buffer.byteLength);
      if (bin) return bin;
    }

    // Try ASCII parser
    const asciiGeom = this.parseAsciiSTL(this.decodeTextBuffer(buffer));
    if (asciiGeom && asciiGeom.getAttribute('position') && asciiGeom.getAttribute('position').count > 0) {
      return asciiGeom;
    }

    // Eindeutig ASCII, aber ohne gültiges Dreieck: nicht als Binärdatei raten
    if (isExplicitAscii) return asciiGeom;

    // Secondary Fallback: Force Binary interpretation if ASCII failed
    return this.readBinarySTL(dataView, faceCount, buffer.byteLength) || asciiGeom;
  }

  /** 'utf-16le' / 'utf-16be' for ASCII STL/OBJ saved as UTF-16 (BOM or every second byte zero), otherwise null */
  utf16Kind(buffer) {
    const n = Math.min(buffer.byteLength, 64);
    const u = new Uint8Array(buffer, 0, n);
    if (n >= 2 && u[0] === 0xFF && u[1] === 0xFE) return 'utf-16le';
    if (n >= 2 && u[0] === 0xFE && u[1] === 0xFF) return 'utf-16be';
    if (n >= 8 && n % 2 === 0) {
      let text = 0, zero = 0;
      for (let i = 0; i < n; i += 2) { if (u[i] >= 9 && u[i] < 127) text++; if (u[i + 1] === 0) zero++; }
      if (text >= n / 2 * 0.8 && zero >= n / 2 * 0.8) return 'utf-16le';
    }
    return null;
  }

  decodeTextBuffer(buffer) {
    const kind = this.utf16Kind(buffer);
    return new TextDecoder(kind || 'utf-8', { fatal: false }).decode(buffer);
  }

  fmtCount(n) { return Number(n).toLocaleString(I18n.currentLang === 'en' ? 'en-US' : 'de-DE'); }

  /** Binary STL; skips triangles with non-finite values, notes a truncated file in userData.loadWarnings */
  readBinarySTL(dataView, faceCount, byteLength) {
    const maxPossible = Math.floor((byteLength - 84) / 50);
    const n = Math.min(faceCount > 0 ? faceCount : maxPossible, maxPossible);
    if (n <= 0) return null;
    const vertices = new Float32Array(n * 9);
    const normals = new Float32Array(n * 9);
    let offset = 84, kept = 0;
    for (let f = 0; f < n; f++, offset += 50) {
      let ok = true;
      for (let c = 0; c < 9 && ok; c++) ok = Number.isFinite(dataView.getFloat32(offset + 12 + c * 4, true));
      if (!ok) continue;
      const nx = dataView.getFloat32(offset, true), ny = dataView.getFloat32(offset + 4, true), nz = dataView.getFloat32(offset + 8, true);
      for (let v = 0; v < 3; v++) {
        const vIdx = kept * 9 + v * 3, o = offset + 12 + v * 12;
        vertices[vIdx] = dataView.getFloat32(o, true);
        vertices[vIdx + 1] = dataView.getFloat32(o + 4, true);
        vertices[vIdx + 2] = dataView.getFloat32(o + 8, true);
        normals[vIdx] = nx; normals[vIdx + 1] = ny; normals[vIdx + 2] = nz;
      }
      kept++;
    }
    if (kept === 0) return null;
    const warnings = [];
    if (faceCount > maxPossible) warnings.push(['warnStlTruncated', { got: this.fmtCount(maxPossible), expected: this.fmtCount(faceCount) }]);
    if (kept < n) warnings.push(['warnBadTriangles', { n: this.fmtCount(n - kept) }]);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(kept === n ? vertices : vertices.slice(0, kept * 9), 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(kept === n ? normals : normals.slice(0, kept * 9), 3));
    geom.userData.loadWarnings = warnings;
    return geom;
  }

  /**
   * Parse ASCII STL text: scientific notation, ".5" / "5.", decimal comma; triangles with nan/inf are skipped
   */
  parseAsciiSTL(text) {
    const vertices = [];
    const lines = text.split(/\r?\n/);
    const vertexRegex = /^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/i;
    const num = (s) => parseFloat(s.indexOf('.') < 0 ? s.replace(',', '.') : s);
    const tri = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    let k = 0, bad = 0, triBad = false;

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length < 8) continue;
      const m = vertexRegex.exec(lines[i]);
      if (!m) continue;
      const x = num(m[1]), y = num(m[2]), z = num(m[3]);
      if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) triBad = true;
      tri[k * 3] = x; tri[k * 3 + 1] = y; tri[k * 3 + 2] = z;
      if (++k === 3) {
        if (triBad) bad++; else for (let c = 0; c < 9; c++) vertices.push(tri[c]);
        k = 0; triBad = false;
      }
    }

    const warnings = [];
    if (bad) warnings.push(['warnBadTriangles', { n: this.fmtCount(bad) }]);
    // ohne Dreiecks-Rest, aber auch ohne "endsolid" am Ende: Datei wurde vermutlich abgeschnitten
    if (k || (vertices.length && !/endsolid/i.test(text.slice(-400)))) warnings.push(['warnAsciiCutOff', {}]);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geom.computeVertexNormals();
    geom.userData.loadWarnings = warnings;
    return geom;
  }

  /**
   * Set original geometry, analyze and render
   */
  /** fills the object picker (3MF with several objects) or hides it */
  setObjects3mf(info) {
    this.objects3mf = info || null;
    this._objBase = this.currentFileRawName;
    const block = document.getElementById('objectBlock'), sel = document.getElementById('objectSelect');
    if (!block || !sel) return;
    block.hidden = !info;
    if (!info) return;
    const nObj = info.list.length;
    const opts = [`<option value="all">${I18n.t('objAll', { n: nObj })}</option>`];
    info.list.forEach((o, i) => {
      const tris = Math.round((o.i1 - o.i0) / 3).toLocaleString(I18n.currentLang === 'en' ? 'en-US' : 'de-DE');
      const nm = (o.name || I18n.t('objDefault', { n: i + 1 })).replace(/[<>&"]/g, '');
      opts.push(`<option value="${i}">${nm} (${tris} \u25b3${o.plate ? ', ' + I18n.t('objPlate', { n: o.plate }) : ''})</option>`);
    });
    sel.innerHTML = opts.join('');
    sel.value = 'all';
  }

  /** the user picked one object of a 3MF (or "all"): that mesh becomes the model, like loading a new file */
  selectObject3mf(value) {
    const info = this.objects3mf; if (!info) return;
    const sel = document.getElementById('objectSelect');
    let positions, indices, label = '';
    if (value === 'all') {
      positions = info.pos.slice(); indices = info.idx.slice();
    } else {
      const o = info.list[+value]; if (!o) return;
      positions = info.pos.slice(o.p0, o.p1);
      const nv0 = o.p0 / 3;
      indices = new Uint32Array(o.i1 - o.i0);
      for (let k = 0; k < indices.length; k++) indices[k] = info.idx[o.i0 + k] - nv0;
      label = '_' + ((o.name || `objekt${+value + 1}`).replace(/[^\w\-\u00c0-\u024f]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || `objekt${+value + 1}`);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    g.computeVertexNormals();
    const keep = this.objects3mf, base = this._objBase;
    this.setOriginalModel(g, this.currentFileSize);
    this.objects3mf = keep;
    this.currentFileRawName = base + label;
    if (sel) sel.value = value;
    this.showToast(I18n.t('objLoaded', { name: value === 'all' ? I18n.t('objAllShort') : (info.list[+value].name || I18n.t('objDefault', { n: +value + 1 })) }), 'info');
  }

  /** Back to the start state (new model or changed options). */
  resetRepairButtons() {
    const btnAuto = document.getElementById('btnAutoRepair');
    const btnAutoSpan = btnAuto ? btnAuto.querySelector('span') : null;
    if (btnAuto) {
      btnAuto.classList.remove('running', 'done');
      btnAuto.disabled = false;
      if (btnAutoSpan) btnAutoSpan.textContent = typeof I18n !== 'undefined' ? I18n.t('btnAutoRepair') : 'Auto-Reparatur starten';
    }
    const stickyAuto = document.getElementById('btnStickyAutoRepair');
    if (stickyAuto) {
      stickyAuto.classList.remove('running', 'done');
      stickyAuto.disabled = false;
      const stickySpan = stickyAuto.querySelector('span');
      if (stickySpan) stickySpan.textContent = typeof I18n !== 'undefined' ? I18n.t('btnAutoRepair') : 'Auto-Reparatur starten';
    }
    const mobileAuto = document.getElementById('mobileBtnAutoRepair');
    if (mobileAuto) {
      mobileAuto.classList.remove('running', 'done');
      mobileAuto.disabled = false;
      const mobileSpan = document.getElementById('mobileBtnRepairText');
      if (mobileSpan) mobileSpan.textContent = typeof I18n !== 'undefined' ? I18n.t('btnAutoRepair') : 'Auto-Reparatur';
    }
  }

  setOriginalModel(geometry, fileSizeBytes = 0) {
    document.documentElement.removeAttribute('data-model');
    this.setModelControls(true);
    document.querySelectorAll('.mode-btn[data-mode="original"], .mode-quick-btn[data-mode="original"]').forEach((b) => { b.disabled = false; });
    ['btnAutoRepair', 'mobileBtnAutoRepair', 'btnStickyAutoRepair'].forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = false; });
    setTimeout(() => this.splitMode?.refresh(), 0);
    // Abort any ongoing repair operation
    if (this.repairAbortController) {
      try {
        this.repairAbortController.abort('USER_NEW_MODEL');
      } catch (e) {}
      this.repairAbortController = null;
    }

    // Automatically center and drop on bed
    this.originalGeometry = MeshRepairer.alignToBed(geometry);
    this.baseFullDetailGeometry = this.originalGeometry.clone();
    this.rawLoadedGeometry = this.originalGeometry.clone();
    this.currentScaleFactor = 1.0;
    this.repairedGeometry = null;
    this.hasAutoRepaired = false;
    this.shellViewOn = false;
    this.shellAutoPending = true; // show parts in color automatically if the new model has several
    this.currentMode = 'original';
    this.currentFileSize = fileSizeBytes;

    // Reset view mode buttons: 'original' active, 'repaired' and 'split' disabled
    document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
      b.classList.remove('active');
      if (b.dataset.mode === 'original') {
        b.disabled = false;
        b.classList.add('active');
      } else {
        b.disabled = true;
      }
    });

    // Reset scanner overlay, progress bar & abort/cancel buttons
    const timeoutBox = document.getElementById('timeoutNoticeBox');
    if (timeoutBox) timeoutBox.style.display = 'none';
    const repairOverlay = document.getElementById('repairScanOverlay');
    if (repairOverlay) repairOverlay.classList.remove('active');
    const btnCancel = document.getElementById('btnCancelAutoRepair');
    if (btnCancel) btnCancel.style.display = 'none';
    const scanProgressBar = document.getElementById('scanProgressBar');
    if (scanProgressBar) scanProgressBar.style.width = '0%';
    const scanPercentText = document.getElementById('scanPercentText');
    if (scanPercentText) scanPercentText.textContent = '0%';

    this.resetRepairButtons();

    // Reset before/after delta badges
    const vDelta = document.getElementById('v-delta-badge');
    if (vDelta) vDelta.style.display = 'none';
    const tDelta = document.getElementById('t-delta-badge');
    if (tDelta) tDelta.style.display = 'none';

    // Clear file input value so re-selecting the same file fires 'change' event
    const fileInput = document.getElementById('fileInput');
    if (fileInput) fileInput.value = '';

    // Update File info badge
    const fileBadge = document.getElementById('fileBadge');
    if (fileBadge) fileBadge.style.display = 'flex';
    const demoBtn = document.getElementById('btnLoadDemo');
    if (demoBtn) demoBtn.hidden = true;
    const fileNameText = document.getElementById('fileNameText');
    if (fileNameText) fileNameText.textContent = this.currentFileName;
    const fileSizeText = document.getElementById('fileSizeText');
    if (fileSizeText) fileSizeText.textContent = this.formatBytes(fileSizeBytes);

    // Reset Decimate slider & label & disable reset decimate button
    const decimateSlider = document.getElementById('decimateRatio');
    if (decimateSlider) decimateSlider.value = '50';
    if (typeof this.updateDecimateSliderLabel === 'function') {
      this.updateDecimateSliderLabel();
    }
    const btnResetDecimate = document.getElementById('btnResetDecimate');
    if (btnResetDecimate) btnResetDecimate.disabled = true;

    // Reset Smooth slider & label & disable reset smooth button
    const smoothSlider = document.getElementById('smoothIntensity');
    if (smoothSlider) {
      smoothSlider.value = '2';
      const smoothVal = document.getElementById('smoothIntensityValue');
      if (smoothVal) smoothVal.textContent = typeof I18n !== 'undefined' ? I18n.t('levelMedium') : 'Mittel';
    }
    const btnResetSmooth = document.getElementById('btnResetSmooth');
    if (btnResetSmooth) btnResetSmooth.disabled = true;
    const smoothAlert = document.getElementById('smoothFeasibilityAlert');
    if (smoothAlert) smoothAlert.style.display = 'none';

    // Reset Scale inputs, UI badge & disable reset scale button
    const customScaleInput = document.getElementById('customScaleInput');
    if (customScaleInput) customScaleInput.value = '';
    this.updateScaleUI();
    const btnResetScale = document.getElementById('btnResetScale');
    if (btnResetScale) btnResetScale.disabled = true;

    // Reset Overhang Angle slider & label
    const overhangSlider = document.getElementById('overhangAngleSlider');
    const overhangVal = document.getElementById('overhangAngleValue');
    if (overhangSlider) overhangSlider.value = '45';
    if (overhangVal) overhangVal.textContent = '45°';

    // Reset Material & Infill options
    const materialSelect = document.getElementById('materialSelect');
    if (materialSelect) materialSelect.value = 'PLA';
    const infillSlider = document.getElementById('infillSlider');
    if (infillSlider) {
      infillSlider.value = '10';
      const infillVal = document.getElementById('infillValue');
      if (infillVal) infillVal.textContent = '10%';
    }

    // Close all collapsible drawers in the sidebar
    const toggleOverhangDrawer = document.getElementById('toggleOverhangDrawer');
    const overhangDrawerContent = document.getElementById('overhangDrawerContent');
    if (overhangDrawerContent) {
      overhangDrawerContent.style.display = 'none';
      toggleOverhangDrawer?.classList.remove('expanded');
      toggleOverhangDrawer?.setAttribute('aria-expanded', 'false');
    }

    const toggleScaleDrawer = document.getElementById('toggleScaleDrawer');
    const scaleDrawerContent = document.getElementById('scaleDrawerContent');
    if (scaleDrawerContent) {
      scaleDrawerContent.style.display = 'none';
      toggleScaleDrawer?.classList.remove('expanded');
      toggleScaleDrawer?.setAttribute('aria-expanded', 'false');
    }

    // Reset all Issue expandable cards
    document.querySelectorAll('.issue-item.expanded').forEach((el) => {
      el.classList.remove('expanded');
    });

    // Reset viewport tool toggle buttons
    const toggleOverhangViewportBtn = document.getElementById('toggleOverhangs');
    const toggleOverhangDrawerBtn = document.getElementById('btnToggleOverhangOverlay');
    const toggleWireframeBtn = document.getElementById('toggleWireframe');
    const toggleErrorsBtn = document.getElementById('toggleErrors');
    const toggleBedBtn = document.getElementById('toggleBed');

    if (toggleOverhangViewportBtn) toggleOverhangViewportBtn.classList.remove('active');
    if (toggleOverhangDrawerBtn) toggleOverhangDrawerBtn.classList.remove('active');
    const overhangHud = document.getElementById('viewerOverhangHud');
    if (overhangHud) overhangHud.style.display = 'none';
    if (toggleWireframeBtn) toggleWireframeBtn.classList.remove('active');
    if (toggleErrorsBtn) toggleErrorsBtn.classList.add('active');
    if (toggleBedBtn) toggleBedBtn.classList.add('active');

    // Switch back to Repair tab by default
    this.switchSidebarTab('repair');

    // Reset pipeline steps
    document.getElementById('pipeUpload')?.classList.remove('active');
    document.getElementById('pipeUpload')?.classList.add('done');
    document.getElementById('pipeAnalyze')?.classList.remove('active');
    document.getElementById('pipeAnalyze')?.classList.add('done');
    document.getElementById('pipeRepair')?.classList.remove('active', 'done');
    document.getElementById('pipeExport')?.classList.remove('active', 'done');

    // Enable repair, bed transformation, decimation & smooth buttons
    if (document.getElementById('btnDropToBed')) document.getElementById('btnDropToBed').disabled = false;
    if (document.getElementById('hudBtnDropToBed')) document.getElementById('hudBtnDropToBed').disabled = false;
    if (document.getElementById('btnCenterBed')) document.getElementById('btnCenterBed').disabled = false;
    if (document.getElementById('hudBtnCenterBed')) document.getElementById('hudBtnCenterBed').disabled = false;
    if (document.getElementById('btnRotateX')) document.getElementById('btnRotateX').disabled = false;
    if (document.getElementById('hudBtnRotateX')) document.getElementById('hudBtnRotateX').disabled = false;
    if (document.getElementById('btnRotateY')) document.getElementById('btnRotateY').disabled = false;
    if (document.getElementById('hudBtnRotateY')) document.getElementById('hudBtnRotateY').disabled = false;
    if (document.getElementById('btnRotateZ')) document.getElementById('btnRotateZ').disabled = false;
    if (document.getElementById('hudBtnRotateZ')) document.getElementById('hudBtnRotateZ').disabled = false;
    if (document.getElementById('btnScaleInchToMm')) document.getElementById('btnScaleInchToMm').disabled = false;
    if (document.getElementById('btnScaleMmToInch')) document.getElementById('btnScaleMmToInch').disabled = false;
    if (document.getElementById('btnDecimate')) document.getElementById('btnDecimate').disabled = false;
    if (document.getElementById('btnSmoothMesh')) document.getElementById('btnSmoothMesh').disabled = false;
    document.getElementById('exportButtonGroup')?.querySelectorAll('button').forEach((b) => (b.disabled = false));

    // Reset Viewport tools, overlays, and camera
    if (this.viewer?.resetViewportState) {
      this.viewer.resetViewportState();
    }

    // Render in viewport
    this.viewer.setOriginalGeometry(this.originalGeometry);

    // Analyze mesh topology and update highlights
    this.runAnalysis(this.originalGeometry, true);
  }

  /** "Eco" button in the viewer toolbar: Auto -> On -> Off. It lives in the shared toolbar, so it must work without the split module being loaded. */
  initEcoButton() {
    const btn = document.getElementById('toggleEco'); if (!btn || btn.dataset.ecoBound) return;
    btn.dataset.ecoBound = '1';
    const paint = () => {
      btn.classList.toggle('active', perf.eco); btn.setAttribute('aria-pressed', String(perf.eco));
      const st = I18n.t(perf.mode === 'auto' ? 'ecoAuto' : perf.mode === 'on' ? 'ecoOn' : 'ecoOff', { r: I18n.t('ecoWhy_' + perf.reason) });
      btn.title = st; btn.setAttribute('aria-label', st);
    };
    btn.addEventListener('click', () => { perf.cycle(); paint(); this.showToast?.(btn.title, 'info'); this.viewer?.requestRender(); });
    perf.onChange(paint); document.addEventListener('languagechange', paint); paint();
  }

  // ---------------------------------------------------------------- checks: wall thickness, self-intersections (Erweitert)
  initChecks() {
    this.checkJob = null;
    document.getElementById('btnCheckThickness')?.addEventListener('click', () => this.runCheck('thickness'));
    document.getElementById('btnCheckIntersect')?.addEventListener('click', () => this.runCheck('intersect'));
    document.getElementById('btnCheckClear')?.addEventListener('click', () => this.clearChecks());
    this.fixJob = null;
    document.getElementById('btnIntersectFix')?.addEventListener('click', () => this.runFix('repair'));
    document.getElementById('btnRemesh')?.addEventListener('click', () => this.runFix('remesh'));
    document.getElementById('remeshVoxel')?.addEventListener('input', () => this.updateRemeshInfo());
    this.fixUndo = null;
    document.getElementById('btnFixUndo')?.addEventListener('click', () => this.undoFix());
  }

  /** Puts the model back to the state before the last fix. */
  undoFix() {
    const u = this.fixUndo;
    if (!u) return;
    this.fixUndo = null;
    if (u.orig !== this.originalGeometry) { const b = document.getElementById('btnFixUndo'); if (b) b.hidden = true; return; }
    const btn = document.getElementById('btnFixUndo'); if (btn) btn.hidden = true;
    this.clearChecks();
    if (u.geom) {
      this.repairedGeometry = u.geom;
      this.baseFullDetailGeometry = u.base;
      this.hasAutoRepaired = u.hasAuto;
      this.viewer.setRepairedGeometry(u.geom, u.smooth);
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => { b.disabled = false; b.classList.toggle('active', b.dataset.mode === 'repaired'); });
      this.currentMode = 'repaired';
      this.runAnalysis(u.geom, false);
    } else {
      this.repairedGeometry = null;
      this.baseFullDetailGeometry = u.base;
      this.hasAutoRepaired = false;
      if (this.viewer.repairedMesh) {
        this.viewer.scene.remove(this.viewer.repairedMesh);
        this.viewer.repairedMesh.geometry.dispose();
        this.viewer.repairedMesh = null;
      }
      this.viewer.switchViewMode('original');
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.mode === 'original');
        b.disabled = b.dataset.mode !== 'original';
      });
      this.currentMode = 'original';
      this.runAnalysis(this.originalGeometry, true);
    }
    this.showToast(I18n.t('fixUndone'), 'info');
  }

  // ---------------------------------------------------------------- fix self-intersections: local repair, or voxel remesh as the second way
  fixBox() { return document.getElementById('intersectFix'); }

  hideFix() {
    this.cancelFix();
    const box = this.fixBox(); if (box) box.hidden = true;
    const res = document.getElementById('intersectFixResult'); if (res) res.textContent = '';
    document.getElementById('fixRemeshWay')?.classList.remove('is-suggested');
  }

  showFix() {
    const src = this.repairedGeometry || this.originalGeometry;
    const box = this.fixBox();
    if (!box || !src) return;
    box.hidden = false;
    const res = document.getElementById('intersectFixResult'); if (res) res.textContent = '';
    document.getElementById('fixRemeshWay')?.classList.remove('is-suggested');
    const input = document.getElementById('remeshVoxel');
    src.computeBoundingBox();
    const bb = src.boundingBox;
    if (input) input.value = String(suggestVoxel([bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.max.y, bb.max.z]));
    this.updateRemeshInfo();
  }

  /** Smallest voxel size (mm, 0.05 steps) that stays within the cell limit. */
  minVoxel(bb) {
    const mn = [bb.min.x, bb.min.y, bb.min.z], mx = [bb.max.x, bb.max.y, bb.max.z];
    let h = Math.max(0.05, Math.round(Math.cbrt(((mx[0] - mn[0]) * (mx[1] - mn[1]) * (mx[2] - mn[2])) / REMESH_MAX_CELLS) / 0.05) * 0.05);
    while (voxelGrid(mn, mx, h).cells > REMESH_MAX_CELLS) h = Math.round((h + 0.05) * 100) / 100;
    return h;
  }

  /** Shows the cell count for the entered voxel size; returns the size when it is usable. */
  updateRemeshInfo() {
    const src = this.repairedGeometry || this.originalGeometry;
    const info = document.getElementById('remeshInfo'), input = document.getElementById('remeshVoxel'), btn = document.getElementById('btnRemesh');
    if (!src || !info || !input) return null;
    src.computeBoundingBox();
    const bb = src.boundingBox, h = parseFloat(input.value);
    let usable = null;
    if (!(h >= 0.05)) info.textContent = '';
    else {
      const g = voxelGrid([bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.max.y, bb.max.z], h);
      if (g.cells > REMESH_MAX_CELLS) info.textContent = I18n.t('fixVoxelTooFine', { min: String(this.minVoxel(bb)).replace('.', I18n.currentLang === 'en' ? '.' : ',') });
      else { info.textContent = I18n.t('fixVoxelInfo', { cells: (g.cells / 1e6).toFixed(1).replace('.', I18n.currentLang === 'en' ? '.' : ',') }); usable = h; }
    }
    info.classList.toggle('is-warn', usable === null && !!info.textContent);
    if (btn && !this.fixJob) btn.disabled = usable === null;
    return usable;
  }

  cancelFix() {
    if (this.fixJob) { clearTimeout(this.fixJob.timer); this.fixJob.worker.terminate(); this.fixJob = null; }
    this.setFixButtons(null);
  }

  setFixProgress(percent, stage) {
    const res = document.getElementById('intersectFixResult');
    if (res) res.textContent = I18n.t('fixStage_' + (stage || 'start'), { percent });
  }

  setFixButtons(running, percent = 0, stage = 'start') {
    const local = document.getElementById('btnIntersectFix'), re = document.getElementById('btnRemesh');
    if (local) { local.disabled = running === 'remesh'; local.textContent = running === 'repair' ? I18n.t('btnCheckCancel') : I18n.t('btnFixLocal'); }
    if (re) { re.disabled = running === 'repair' || (!running && this.updateRemeshInfo() === null); re.textContent = running === 'remesh' ? I18n.t('btnCheckCancel') : I18n.t('btnRemesh'); }
    const res = document.getElementById('intersectFixResult');
    if (running && res) res.textContent = I18n.t('fixStage_' + stage, { percent });
  }

  async runFix(mode) {
    if (this.fixJob) { if (this.fixJob.mode === mode) this.cancelFix(); return; }
    const src = this.repairedGeometry || this.originalGeometry;
    if (!src) return;
    const res = document.getElementById('intersectFixResult');
    let voxel = 0;
    if (mode === 'remesh') {
      voxel = this.updateRemeshInfo();
      if (!voxel) return;
    }
    const whole = mode === 'remesh' && !!document.getElementById('remeshWhole')?.checked;
    const undoState = { geom: this.repairedGeometry, base: this.baseFullDetailGeometry, hasAuto: this.hasAutoRepaired, smooth: false, orig: this.originalGeometry };
    const posArr = src.getAttribute('position').array;
    const rawPositions = posArr instanceof Float32Array ? posArr.slice() : Float32Array.from(posArr);
    const rawIndices = src.index ? Uint32Array.from(src.index.array) : null;
    src.computeBoundingBox();
    const bbBefore = src.boundingBox.clone();
    let worker;
    try { worker = new Worker(new URL('./workers/selffix.worker.js', import.meta.url), { type: 'module' }); } catch (err) { res.textContent = I18n.t('checkFailed'); return; }
    const timer = setTimeout(() => {
      if (this.fixJob?.worker !== worker) return;
      this.cancelFix();
      res.textContent = I18n.t('checkTimeout');
    }, 240000);
    this.fixJob = { mode, worker, timer };
    this.setFixButtons(mode, 0, 'start');
    const finish = () => { clearTimeout(timer); worker.terminate(); this.fixJob = null; this.setFixButtons(null); };
    const fail = (key) => { res.textContent = I18n.t(key); document.getElementById('fixRemeshWay')?.classList.toggle('is-suggested', mode === 'repair'); };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { if (this.fixJob?.worker === worker) this.setFixProgress(m.percent, m.stage); return; }
      finish();
      if (m.type === 'error') { console.warn('Fix failed:', m.error); fail('checkFailed'); return; }
      if ((this.repairedGeometry || this.originalGeometry) !== src) return; // model changed meanwhile
      const r = m.data;
      if (!r.ok) {
        if (r.reason === 'tooFine') { this.updateRemeshInfo(); return; }
        if (mode === 'remesh' && !whole) { fail({ stitch: 'fixRemeshLocalFail', notClosed: 'fixRemeshLocalFail', regionBig: 'fixRemeshLocalBig' }[r.reason] || 'fixRemeshLocalFail'); return; }
        fail({ tooBig: 'fixLocalBig', tooMany: 'fixLocalBig', notSolid: 'fixLocalOpen', noCuts: 'fixLocalNone' }[r.reason] || 'fixLocalFail');
        return;
      }
      if (r.unchanged) { fail(mode === 'remesh' && !whole ? 'fixRemeshNone' : 'fixLocalNone'); return; }
      const g = this.geometryFromArrays(r.positions, r.indices);
      g.computeBoundingBox();
      const a = bbBefore, b = g.boundingBox;
      const dev = Math.max(Math.abs((a.max.x - a.min.x) - (b.max.x - b.min.x)), Math.abs((a.max.y - a.min.y) - (b.max.y - b.min.y)), Math.abs((a.max.z - a.min.z) - (b.max.z - b.min.z)));
      this.applyShellResult(g);
      this.clearChecks();
      this.fixUndo = undoState;
      const ub = document.getElementById('btnFixUndo'); if (ub) ub.hidden = false;
      const out = document.getElementById('checkIntersectResult');
      const num = (x, d) => x.toFixed(d).replace('.', I18n.currentLang === 'en' ? '.' : ',');
      let text;
      if (mode === 'remesh' && !whole) text = I18n.t(r.remaining ? 'fixPartRest' : 'fixPartDone', { replaced: this.fmtCount(r.replaced), total: this.fmtCount(r.total), rest: r.remaining });
      else if (mode === 'remesh') text = I18n.t(r.remaining ? 'fixRemeshRest' : 'fixRemeshDone', { tris: this.fmtCount(r.indices.length / 3), dev: num(dev, 2), rest: r.remaining });
      else text = I18n.t(r.remaining ? 'fixLocalDoneRest' : 'fixLocalDone', { pairs: r.pairs, rest: r.remaining });
      if (out) out.textContent = text;
      this.showToast(text, r.remaining ? 'warning' : 'success');
    };
    worker.onerror = (err) => { finish(); fail('checkFailed'); console.warn('Fix worker error:', err.message); };
    const transfer = [rawPositions.buffer].concat(rawIndices ? [rawIndices.buffer] : []);
    worker.postMessage({ mode, positions: rawPositions, indices: rawIndices, voxel }, transfer);
  }

  clearChecks() {
    this.cancelCheck();
    this.hideFix?.();
    this.resetPockets?.();
    this.viewer.clearCheckOverlay();
    for (const id of ['checkThicknessResult', 'checkIntersectResult']) { const el = document.getElementById(id); if (el) el.textContent = ''; }
    const b = document.getElementById('btnCheckClear'); if (b) b.hidden = true;
  }

  cancelCheck() {
    if (this.checkJob) { clearTimeout(this.checkJob.timer); this.checkJob.worker.terminate(); this.checkJob = null; }
    this.setCheckButtons(null);
  }

  /** While a check runs its button becomes "Abbrechen" and the other one is disabled. */
  setCheckButtons(running, percent = 0) {
    const ids = { thickness: 'btnCheckThickness', intersect: 'btnCheckIntersect' };
    const keys = { thickness: 'btnCheckThickness', intersect: 'btnCheckIntersect' };
    for (const kind of Object.keys(ids)) {
      const b = document.getElementById(ids[kind]);
      if (!b) continue;
      b.disabled = !!running && running !== kind;
      b.textContent = running === kind ? I18n.t('btnCheckCancel') : I18n.t(keys[kind]);
    }
    const res = document.getElementById(running === 'thickness' ? 'checkThicknessResult' : 'checkIntersectResult');
    if (running && res) res.textContent = I18n.t('checkRunning', { percent });
  }

  async runCheck(kind) {
    if (this.checkJob) { if (this.checkJob.kind === kind) this.cancelCheck(); return; }
    const src = this.repairedGeometry || this.originalGeometry;
    if (!src) return;
    const target = this.repairedGeometry ? 'repaired' : 'original';
    const resEl = document.getElementById(kind === 'thickness' ? 'checkThicknessResult' : 'checkIntersectResult');
    const triCount = src.index ? src.index.count / 3 : src.getAttribute('position').count / 3;
    if (triCount > 1500000) {
      document.getElementById('checkThicknessResult').textContent = '';
      document.getElementById('checkIntersectResult').textContent = '';
      resEl.textContent = I18n.t('checkTooBig', { max: '1.500.000' });
      return;
    }
    this.viewer.clearCheckOverlay();
    this.hideFix();
    document.getElementById('checkThicknessResult').textContent = '';
    document.getElementById('checkIntersectResult').textContent = '';

    // Raw copy goes to the worker (transferred, not cloned); the worker welds the vertices itself so the UI thread stays free
    const posArr = src.getAttribute('position').array;
    const rawPositions = posArr instanceof Float32Array ? posArr.slice() : Float32Array.from(posArr);
    const rawIndices = src.index ? Uint32Array.from(src.index.array) : null;
    const nozzle = parseFloat(document.getElementById('checkNozzle')?.value || '0.4');
    const perimeters = parseInt(document.getElementById('checkPerimeters')?.value || '2', 10);
    const thr = Math.round(nozzle * perimeters * 1.075 * 100) / 100;

    const url = new URL(kind === 'thickness' ? './workers/thickness.worker.js' : './workers/selfintersect.worker.js', import.meta.url);
    let worker;
    try { worker = new Worker(url, { type: 'module' }); } catch (err) { resEl.textContent = I18n.t('checkFailed'); return; }
    const timer = setTimeout(() => {
      if (this.checkJob?.worker !== worker) return;
      worker.terminate();
      this.checkJob = null;
      this.setCheckButtons(null);
      resEl.textContent = I18n.t('checkTimeout');
    }, 120000);
    this.checkJob = { kind, worker, timer };
    this.setCheckButtons(kind, 0);

    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        const res = document.getElementById(kind === 'thickness' ? 'checkThicknessResult' : 'checkIntersectResult');
        if (res && this.checkJob?.worker === worker) res.textContent = I18n.t('checkRunning', { percent: m.percent });
      } else if (m.type === 'result') {
        clearTimeout(timer);
        worker.terminate();
        this.checkJob = null;
        this.setCheckButtons(null);
        if ((this.repairedGeometry || this.originalGeometry) !== src) return; // model changed meanwhile
        try {
          if (kind === 'thickness') this.showThicknessResult(m.data, target, thr);
          else this.showIntersectResult(m.data, target);
        } catch (err) {
          console.warn('Showing check result failed:', err);
          resEl.textContent = I18n.t('checkFailed');
        }
        const clr = document.getElementById('btnCheckClear'); if (clr) clr.hidden = !this.viewer.hasCheckOverlay();
      } else if (m.type === 'error') {
        clearTimeout(timer);
        worker.terminate();
        this.checkJob = null;
        this.setCheckButtons(null);
        resEl.textContent = I18n.t('checkFailed');
        console.warn('Check failed:', m.error);
      }
    };
    worker.onerror = (err) => {
      clearTimeout(timer);
      worker.terminate();
      this.checkJob = null;
      this.setCheckButtons(null);
      resEl.textContent = I18n.t('checkFailed');
      console.warn('Check worker error:', err.message);
    };
    const transfer = [rawPositions.buffer].concat(rawIndices ? [rawIndices.buffer] : []);
    if (kind === 'thickness') worker.postMessage({ positions: rawPositions, indices: rawIndices, weld: true, thresholdMm: thr, nozzleMm: nozzle, perimeters }, transfer);
    else worker.postMessage({ positions: rawPositions, indices: rawIndices }, transfer);
  }

  showThicknessResult(data, target, thr) {
    const { positions, indices, normals } = data;
    const el = document.getElementById('checkThicknessResult');
    const min = data.minThicknessMm >= 999 ? null : data.minThicknessMm;
    if (min === null) {
      // Nothing measured below 15 mm: a solid / chunky body. Not a failure, so say so and paint the model green
      el.textContent = I18n.t('checkThicknessSolid', { thr: thr.toFixed(2) });
      const n = positions.length / 3, green = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { green[3 * i] = 0.13; green[3 * i + 1] = 0.77; green[3 * i + 2] = 0.37; }
      this.viewer.setCheckOverlay(target, { positions, indices, colors: green, normals });
      return;
    }
    const bad = data.criticalPercent > 0 || min < thr;
    el.textContent = I18n.t(bad ? 'checkThicknessBad' : 'checkThicknessOk', { min: min.toFixed(2), thr: thr.toFixed(2), pct: Math.max(1, data.criticalPercent) });
    // Heat map: red below threshold, yellow up to 2x threshold, green above; grey where nothing was measured
    const V = positions.length / 3, colors = new Float32Array(V * 3), buf = data.thicknessBuffer;
    for (let i = 0; i < V; i++) {
      const d = buf[i];
      let r, g, b;
      if (!(d > 0)) { r = 0.39; g = 0.45; b = 0.55; }
      else if (d < thr) { r = 1; g = 0.15 + 0.35 * (d / thr); b = 0.1; }
      else if (d < 2 * thr) { const f = (d - thr) / thr; r = 1 - 0.78 * f; g = 0.85; b = 0.1 + 0.2 * f; }
      else { r = 0.13; g = 0.77; b = 0.37; }
      colors[3 * i] = r; colors[3 * i + 1] = g; colors[3 * i + 2] = b;
    }
    const lines = new Float32Array((data.wallPairs || []).filter((p) => p.dist < thr).length * 6);
    let k = 0;
    for (const p of data.wallPairs || []) if (p.dist < thr) { lines.set(p.p1, k); lines.set(p.p2, k + 3); k += 6; }
    this.viewer.setCheckOverlay(target, { positions, indices, colors, normals, lines });
  }

  showIntersectResult(data, target) {
    const { positions, indices } = data;
    const el = document.getElementById('checkIntersectResult');
    const n = data.triangles.length;
    if (!n) { el.textContent = I18n.t('checkIntersectOk'); return; }
    el.textContent = I18n.t(data.truncated ? 'checkIntersectBadMore' : 'checkIntersectBad', { count: n.toLocaleString() });
    const sub = new Uint32Array(n * 3);
    for (let i = 0; i < n; i++) { const t = data.triangles[i]; sub[3 * i] = indices[3 * t]; sub[3 * i + 1] = indices[3 * t + 1]; sub[3 * i + 2] = indices[3 * t + 2]; }
    this.viewer.setCheckOverlay(target, { positions, indices: sub });
    this.showFix();
  }

  // ---------------------------------------------------------------- bores that stay open (Erweitert)
  collectBores(source) {
    const st = this.holeState;
    if (!st || st.source !== source || !st.bores.size) return [];
    const depth = Math.max(0, parseFloat(document.getElementById('holeBoreDepth')?.value || '0') || 0);
    return st.holes.filter((h) => st.selected.has(h.id) && st.bores.has(h.id)).map((h) => ({ id: h.id, loop: h.loop, normal: h.normal, depth }));
  }

  /** Cuts the listed bores out of the (already filled) geometry. Returns { geometry?, toast } and never throws. */
  async carveBoresInto(geometry, bores) {
    try {
      const { loadManifold } = await import('./csg.js?v=2.0.0');
      const wasm = await loadManifold();
      const posArr = geometry.getAttribute('position').array;
      const res = carveBores(posArr instanceof Float32Array ? posArr : Float32Array.from(posArr), geometry.index ? Uint32Array.from(geometry.index.array) : null, bores, { wasm });
      if (res.error === 'notClosed') return { toast: { text: I18n.t('toastBoresOpenMesh'), type: 'warning' } };
      if (res.failed.length === bores.length) return { toast: { text: I18n.t('toastBoresError'), type: 'warning' } };
      const g = this.geometryFromArrays(res.positions, res.indices);
      return res.failed.length
        ? { geometry: g, toast: { text: I18n.t('toastBoresFailed', { count: res.failed.length }), type: 'warning' } }
        : { geometry: g, toast: { text: I18n.t('toastBoresDone', { count: bores.length }), type: 'success' } };
    } catch (err) {
      console.warn('Carving bores failed:', err);
      return { toast: { text: I18n.t('toastBoresError'), type: 'warning' } };
    }
  }

  geometryFromArrays(positions, indices) {
    let g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    g = g.toNonIndexed(); // same flat-shaded, non-indexed form the repair produces
    g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }

  // ---------------------------------------------------------------- engraved recesses (Erweitert)
  initPockets() {
    this.pocketState = null;
    document.getElementById('btnPocketPick')?.addEventListener('click', () => this.togglePocketPick());
    document.getElementById('btnPocketApply')?.addEventListener('click', () => this.applyPockets());
  }

  resetPockets() {
    this.pocketState = null;
    this.viewer?.disableSurfacePick();
    const r = document.getElementById('pocketResult'); if (r) r.textContent = '';
    const a = document.getElementById('btnPocketApply'); if (a) a.hidden = true;
    const p = document.getElementById('btnPocketPick'); if (p) p.textContent = I18n.t('btnPocketPick');
  }

  togglePocketPick() {
    const btn = document.getElementById('btnPocketPick'), res = document.getElementById('pocketResult');
    if (this.viewer.isSurfacePicking()) { this.resetPockets(); return; }
    this.resetPockets();
    this.viewer.clearCheckOverlay();
    if (btn) btn.textContent = I18n.t('btnPocketPickCancel');
    if (res) res.textContent = I18n.t('pocketsPicking');
    this.viewer.enableSurfacePick((hit) => this.onPocketPick(hit));
  }

  async onPocketPick(hit) {
    const btn = document.getElementById('btnPocketPick'), res = document.getElementById('pocketResult');
    if (btn) btn.textContent = I18n.t('btnPocketPick');
    if (!hit) { if (res) res.textContent = I18n.t('pocketsMissed'); return; }
    const src = this.repairedGeometry || this.originalGeometry;
    if (!src) return;
    const target = this.repairedGeometry ? 'repaired' : 'original';
    const tris = src.index ? src.index.count / 3 : src.getAttribute('position').count / 3;
    if (tris > 1500000) { if (res) res.textContent = I18n.t('pocketsTooBig'); return; }
    await new Promise((r) => setTimeout(r, 0));
    const posArr = src.getAttribute('position').array;
    const w = weldMesh(posArr instanceof Float32Array ? posArr : Float32Array.from(posArr), src.index ? Uint32Array.from(src.index.array) : null, 1e-4);
    const flip = signedVolume(w.positions, w.indices) < 0 ? -1 : 1; // face normals follow the winding; make them point out of the material
    const plane = { point: hit.point, normal: hit.normal.map((x) => x * flip) };
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < w.positions.length; i += 3) for (let c = 0; c < 3; c++) { const x = w.positions[i + c]; if (x < mn[c]) mn[c] = x; if (x > mx[c]) mx[c] = x; }
    const maxDim = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]); // model diagonal: the default size limit (60 %) keeps the whole body itself from counting as a recess
    const sizeEl = document.getElementById('pocketMaxSize');
    if (sizeEl && !sizeEl.value) sizeEl.value = String(Math.max(1, Math.round(maxDim * 0.6)));
    const maxDepth = Math.max(0.1, parseFloat(document.getElementById('pocketMaxDepth')?.value || '3') || 3);
    const maxSize = Math.max(0.5, parseFloat(sizeEl?.value || '') || maxDim * 0.6);
    const found = findPockets(w.positions, w.indices, plane, { maxDepth, maxSize, eps: Math.max(0.005, maxDim * 1e-4) });
    if (!found.pockets.length) { if (res) res.textContent = I18n.t('pocketsNone'); return; }
    this.pocketState = { src, w, plane, pockets: found.pockets, eps: found.eps };
    const depth = Math.max(...found.pockets.map((p) => p.depth));
    if (res) res.textContent = I18n.t('pocketsFound', { count: found.pockets.length, depth: depth.toFixed(2) });
    let n = 0; for (const p of found.pockets) n += p.triangles.length;
    const sub = new Uint32Array(n * 3); let k = 0;
    for (const p of found.pockets) for (const t of p.triangles) { sub[k++] = w.indices[3 * t]; sub[k++] = w.indices[3 * t + 1]; sub[k++] = w.indices[3 * t + 2]; }
    this.viewer.setCheckOverlay(target, { positions: w.positions, indices: sub, color: 0xf97316 });
    const apply = document.getElementById('btnPocketApply'); if (apply) apply.hidden = false;
  }

  applyPockets() {
    const st = this.pocketState;
    if (!st || (this.repairedGeometry || this.originalGeometry) !== st.src) { this.resetPockets(); return; }
    const leveled = levelPockets(st.w.positions, st.pockets, st.plane, st.eps);
    const w2 = weldMesh(leveled, st.w.indices, 1e-4); // floor merges with the rim, wall triangles collapse and drop out
    const count = st.pockets.length;
    const g = this.geometryFromArrays(w2.positions, w2.indices);
    this.applyShellResult(g); // runAnalysis inside clears the highlight and this panel's state
    this.showToast(I18n.t('toastPocketsClosed', { count }), 'success');
  }

  // ---------------------------------------------------------------- hole list (Erweitert)
  initHoleList() {
    this.holeState = { source: null, holes: [], total: 0, selected: new Set(), bores: new Set(), shown: 5, bboxMax: 1, tol: 1e-3 };
    // Segmented controls replace dropdowns: hole fill mode, nozzle, perimeters
    this.initSegmented('segHoleMode', 'optHoleMode');
    this.initSegmented('segNozzle', 'checkNozzle');
    this.initSegmented('segPerimeters', 'checkPerimeters');
    ['segPerimeters', 'segNozzle'].forEach((id) => document.getElementById(id)?.addEventListener('click', () => setTimeout(() => this.updateMaterialMetrics(), 0)));
    // The yellow summary line in the repair card jumps to the hole list
    document.getElementById('holesSummary')?.addEventListener('click', () => {
      const card = document.getElementById('holesCard');
      if (!card || card.hidden) return;
      card.scrollIntoView({ block: 'nearest' });
      card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
    });
    document.getElementById('holeSelAll')?.addEventListener('click', () => { this.holeState.selected = new Set(this.holeState.holes.map((h) => h.id)); this.updateHoleListUi(); });
    document.getElementById('holeSelNone')?.addEventListener('click', () => { this.holeState.selected = new Set(); this.holeState.bores = new Set(); this.updateHoleListUi(); });
    document.getElementById('holeMore')?.addEventListener('click', () => { this.holeState.shown += 10; this.updateHoleListUi(); });
    document.getElementById('optShowPatches')?.addEventListener('change', (e) => this.viewer.setShowPatches(e.target.checked));
    document.addEventListener('languagechange', () => this.updateHoleListUi());
    // Tap a hole in the 3D view to include/exclude it; its row scrolls into view and flashes
    this.viewer.enableHolePicking((id) => {
      const st = this.holeState;
      if (st.selected.has(id)) { st.selected.delete(id); st.bores.delete(id); } else st.selected.add(id);
      const idx = st.holes.findIndex((h) => h.id === id);
      if (idx >= st.shown) st.shown = idx + 1;
      this.updateHoleListUi();
      const row = document.querySelector(`#holeListRows [data-hole-id="${id}"]`);
      if (row) { row.scrollIntoView({ block: 'nearest' }); row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash'); }
    });
  }

  /** Radio-style button group that mirrors its value into a hidden input (so existing code keeps reading .value). */
  initSegmented(groupId, inputId) {
    const group = document.getElementById(groupId), input = document.getElementById(inputId);
    if (!group || !input) return;
    const buttons = [...group.querySelectorAll('button[role="radio"]')];
    const select = (btn) => {
      buttons.forEach((b) => { b.setAttribute('aria-checked', b === btn ? 'true' : 'false'); b.tabIndex = b === btn ? 0 : -1; });
      input.value = btn.dataset.value;
    };
    buttons.forEach((b) => {
      b.addEventListener('click', () => select(b));
      b.addEventListener('keydown', (e) => {
        const i = buttons.indexOf(b);
        const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? buttons[(i + 1) % buttons.length] : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? buttons[(i - 1 + buttons.length) % buttons.length] : null;
        if (next) { e.preventDefault(); select(next); next.focus(); }
      });
    });
    select(buttons.find((b) => b.getAttribute('aria-checked') === 'true') || buttons[0]);
  }

  /** (Re)compute the hole list for the geometry the next repair would start from. Runs after every analysis (cached per geometry). */
  refreshHoleList() {
    const src = this.repairedGeometry || this.originalGeometry;
    if (!src) return;
    const st = this.holeState;
    if (st.source !== src) {
      st.source = src;
      st.holes = [];
      st.selected = new Set();
      st.bores = new Set();
      st.shown = 5;
      try {
        const srcTris = src.index ? src.index.count / 3 : src.getAttribute('position').count / 3;
        if (srcTris > 1500000) throw new Error('mesh too large for the hole list');
        const welded = MeshRepairer.weldVertices(src, 1e-4);
        const pos = welded.getAttribute('position').array;
        const idx = welded.index ? welded.index.array : null;
        if (idx) {
          const res = listHoles(pos, idx);
          src.computeBoundingBox?.();
          const bb = src.boundingBox;
          const size = bb ? Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) : 1;
          st.bboxMax = size || 1;
          st.tol = Math.max(1e-6, 1e-3 * (bb ? bb.min.distanceTo(bb.max) : 1));
          // Largest holes first; the list is capped so thousands of tiny holes never flood the UI (unlisted ones are always filled)
          const volSign = signedVolume(pos, idx) < 0 ? -1 : 1;
          const sorted = res.holes.slice().sort((x, y) => y.diameter - x.diameter);
          st.total = sorted.length;
          st.holes = sorted.slice(0, 200).map((h) => {
            const loop = new Float32Array(h.boundaryVertices.length * 3);
            h.boundaryVertices.forEach((v, k) => { loop[3 * k] = pos[3 * v]; loop[3 * k + 1] = pos[3 * v + 1]; loop[3 * k + 2] = pos[3 * v + 2]; });
            const nrm = loopNormal(loop).map((x) => x * volSign); // outward direction at the opening
            return { id: h.id, edges: h.edges, diameter: h.diameter, centroid: h.centroid, mode: h.mode, loop, normal: nrm };
          });
          st.selected = new Set(st.holes.map((h) => h.id));
        }
      } catch (err) {
        console.warn('Hole list failed:', err);
      }
    }
    this.updateHoleListUi();
  }

  updateHoleListUi() {
    const st = this.holeState;
    const card = document.getElementById('holesCard');
    if (!st || !card) return;
    const holes = st.holes;
    const hasPatches = this.viewer.hasPatches();
    const total = st.total || holes.length;
    card.hidden = !(holes.length || hasPatches);

    // Summary line inside the repair card + count pill
    const sum = document.getElementById('holesSummary');
    if (sum) {
      sum.hidden = !holes.length;
      const t = document.getElementById('holesSummaryText');
      if (t && holes.length) t.textContent = I18n.t(total === 1 ? 'holesSummaryOne' : 'holesSummary', { count: total });
    }
    const pill = document.getElementById('holesCount');
    if (pill) { pill.textContent = holes.length ? String(total) : '\u2713'; pill.classList.toggle('ok', !holes.length); }

    const listWrap = document.getElementById('holeListWrap');
    if (listWrap) listWrap.hidden = !holes.length;
    const patchLabel = document.getElementById('holeShowPatchesLabel');
    if (patchLabel) patchLabel.hidden = !hasPatches;
    const title = document.getElementById('holeListTitle');
    if (title) title.textContent = total === 1 ? I18n.t('holeListTitleOne') : total ? I18n.t('holeListTitle', { count: total }) + (total > holes.length ? ' \u00b7 ' + I18n.t('holeListCapped', { shown: holes.length }) : '') : '';

    const rows = document.getElementById('holeListRows');
    if (rows) {
      rows.textContent = '';
      holes.slice(0, st.shown).forEach((h) => {
        const row = document.createElement('label');
        row.className = 'hole-row' + (st.selected.has(h.id) ? '' : ' is-off');
        row.dataset.holeId = String(h.id);
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = st.selected.has(h.id);
        cb.addEventListener('change', () => { if (cb.checked) st.selected.add(h.id); else { st.selected.delete(h.id); st.bores.delete(h.id); } this.updateHoleListUi(); });
        const text = document.createElement('span');
        text.className = 'hole-text';
        const name = document.createElement('span');
        name.className = 'hole-name';
        name.textContent = I18n.t('holeRowName', { n: h.id + 1, d: h.diameter.toFixed(1) });
        const meta = document.createElement('span');
        meta.className = 'hole-meta';
        meta.textContent = I18n.t('holeRowMeta', { edges: h.edges, mode: I18n.t(h.mode === 'flat' ? 'holeRowFlat' : 'holeRowSmooth') });
        text.append(name, meta);
        row.append(cb, text);
        if (h.diameter > 0.5 * st.bboxMax) {
          const badge = document.createElement('span');
          badge.className = 'hole-badge';
          badge.textContent = I18n.t('holeBadgeLarge');
          row.append(badge);
        }
        const bore = document.createElement('button');
        bore.type = 'button';
        bore.className = 'bore-toggle';
        bore.textContent = '\u2300';
        bore.title = I18n.t('holeBoreToggle');
        bore.setAttribute('aria-label', I18n.t('holeBoreToggle'));
        bore.setAttribute('aria-pressed', st.bores.has(h.id) ? 'true' : 'false');
        bore.disabled = !st.selected.has(h.id);
        bore.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); if (st.bores.has(h.id)) st.bores.delete(h.id); else st.bores.add(h.id); this.updateHoleListUi(); });
        row.append(bore);
        const hover = (on) => this.viewer.setHoleHover(on ? h.id : null, st.selected, st.bores);
        row.addEventListener('mouseenter', () => hover(true));
        row.addEventListener('mouseleave', () => hover(false));
        row.addEventListener('touchstart', () => hover(true), { passive: true });
        row.addEventListener('touchend', () => hover(false), { passive: true });
        rows.appendChild(row);
      });
    }
    const more = document.getElementById('holeMore');
    if (more) {
      const rest = holes.length - st.shown;
      more.hidden = !(rest > 0);
      if (rest > 0) more.textContent = I18n.t('holeMoreBtn', { count: rest });
    }
    const boreWrap = document.getElementById('holeBoreWrap');
    if (boreWrap) boreWrap.hidden = !st.bores.size;
    this.applyHoleContours();
  }

  applyHoleContours() {
    const st = this.holeState;
    // Contours only make sense on the model the list was computed from (the untouched original)
    if (st.source && st.source === this.originalGeometry && !this.repairedGeometry && st.holes.length) {
      this.viewer.setHoleContours(st.holes, st.selected, st.bores);
    } else {
      this.viewer.clearHoleContours();
    }
  }

  /** shouldFill hook for the repair: only holes the user left selected are filled. Unknown holes default to filled. */
  buildHoleFilter(sourceGeom) {
    const st = this.holeState;
    if (!st || st.source !== sourceGeom || !st.holes.length) return null;
    if (st.selected.size === st.holes.length) return null;
    const tol = st.tol;
    return (hole) => {
      let best = null, bd = Infinity;
      for (const h of st.holes) {
        const d = Math.hypot(h.centroid[0] - hole.centroid[0], h.centroid[1] - hole.centroid[1], h.centroid[2] - hole.centroid[2]);
        if (d < bd) { bd = d; best = h; }
      }
      return !(best && bd <= tol && !st.selected.has(best.id));
    };
  }

  /** number of faults the analysis counts (open and non-manifold edges, flipped edges, degenerate triangles) */
  faultCount(a) { return a ? (a.boundaryEdgesCount || 0) + (a.nonManifoldEdgesCount || 0) + (a.invertedEdgesCount || 0) + (a.degenerateTriangles || 0) : 0; }

  /** identity + version of a geometry: tells whether a stored analysis is still valid */
  geomKey(g) {
    const pos = g && g.getAttribute && g.getAttribute('position');
    return pos ? `${g.uuid}:${pos.version}:${pos.count}:${g.index ? g.index.count : 0}` : '';
  }

  /** reuse = true: only refresh the texts and panels from the analysis that is already there (a language or mode switch must not analyse a big model again) */
  runAnalysis(geometry, isOriginal = true, reuse = false) {
    const key = this.geomKey(geometry);
    const analysis = reuse && this.activeAnalysis && this._analysisKey === key ? this.activeAnalysis : MeshAnalyzer.analyze(geometry);
    this._analysisKey = key;
    this.activeAnalysis = analysis;
    this.analyzedGeometry = geometry;
    this.analyzedIsOriginal = isOriginal;
    setTimeout(() => this.refreshHoleList?.(), 0); // after the analysis UI has painted
    this.clearChecks?.();

    // Update UI Cards
    document.getElementById('metricVertices').textContent = analysis.vertexCount.toLocaleString();
    document.getElementById('metricTriangles').textContent = analysis.triangleCount.toLocaleString();

    // Update Before / After Section
    const vStatDisplay = document.getElementById('v-stat-display');
    const tStatDisplay = document.getElementById('t-stat-display');
    const errStatDisplay = document.getElementById('err-stat-display');
    const vDelta = document.getElementById('v-delta-badge');
    const tDelta = document.getElementById('t-delta-badge');
    const vNote = document.getElementById('v-detail-note');
    const tNote = document.getElementById('t-detail-note');
    const errBadge = document.getElementById('errors-badge');
    const errNote = document.getElementById('errors-detail-note');
    const statusPill = document.getElementById('repairStatusPill');

    const totalErrors = (analysis.boundaryEdgesCount || 0) + (analysis.nonManifoldEdgesCount || 0) + (analysis.invertedEdgesCount || 0) + (analysis.degenerateTriangles || 0);

    if (isOriginal) {
      this.originalAnalysis = analysis;

      // Current Mesh Status Before Repair
      if (vStatDisplay) {
        vStatDisplay.innerHTML = `<span data-i18n="labelCurrentMesh">${I18n.t('labelCurrentMesh')}</span> <span id="v-current-val" style="font-weight: 700; color: var(--accent-cyan);">${analysis.vertexCount.toLocaleString()}</span>`;
      }
      if (tStatDisplay) {
        tStatDisplay.innerHTML = `<span data-i18n="labelCurrentMesh">${I18n.t('labelCurrentMesh')}</span> <span id="t-current-val" style="font-weight: 700; color: var(--accent-cyan);">${analysis.triangleCount.toLocaleString()}</span>`;
      }
      if (errStatDisplay) {
        if (totalErrors === 0) {
          errStatDisplay.innerHTML = `<span data-i18n="labelStatusMesh">${I18n.t('labelStatusMesh')}</span> <span id="err-current-val" style="font-weight: 700; color: var(--status-success);">${I18n.t('cleanBadge')}</span>`;
        } else {
          errStatDisplay.innerHTML = `<span data-i18n="labelStatusMesh">${I18n.t('labelStatusMesh')}</span> <span id="err-current-val" style="font-weight: 700; color: var(--status-warning);">${I18n.t('errorsCountLabel', { count: totalErrors })}</span>`;
        }
      }

      if (vDelta) vDelta.style.display = 'none';
      if (tDelta) tDelta.style.display = 'none';

      if (vNote) { vNote.textContent = totalErrors === 0 ? I18n.t('vNotePost') : I18n.t('vNoteAction'); vNote.classList.toggle('ok-line', totalErrors === 0); }
      if (tNote) { tNote.textContent = totalErrors === 0 ? I18n.t('tNotePost') : I18n.t('tNoteAction'); tNote.classList.toggle('ok-line', totalErrors === 0); }
      if (errNote) { errNote.textContent = totalErrors === 0 ? I18n.t('errorsNotePost') : I18n.t('errorsNoteAction'); errNote.classList.toggle('ok-line', totalErrors === 0); }

      if (errBadge) {
        errBadge.style.background = totalErrors === 0 ? 'var(--status-success-bg)' : 'var(--status-warning-bg)';
        errBadge.style.color = totalErrors === 0 ? 'var(--status-success)' : 'var(--status-warning)';
        errBadge.style.borderColor = totalErrors === 0 ? 'var(--status-success-border)' : 'var(--status-warning-border)';
        errBadge.classList.toggle('ok', totalErrors === 0);
        errBadge.textContent = totalErrors === 0 ? '100% Manifold' : totalErrors + ' Fehler';
      }

      if (statusPill) {
        statusPill.className = totalErrors === 0 ? 'status-pill good' : 'status-pill warning';
        statusPill.innerHTML = totalErrors === 0 ? `<span>${I18n.t('statusAlreadyClean')}</span>` : `<span>${I18n.t('statusPreRepair')}</span>`;
      }

      // Update Pipeline Step
      document.getElementById('pipeUpload')?.classList.add('done');
      document.getElementById('pipeAnalyze')?.classList.add('active');
    } else {
      // Repaired Geometry: Display full Vorher -> Nachher Comparison Audit
      const origV = this.originalAnalysis ? this.originalAnalysis.vertexCount : analysis.vertexCount;
      const origT = this.originalAnalysis ? this.originalAnalysis.triangleCount : analysis.triangleCount;
      const origErrors = this.originalAnalysis ? 
        (this.originalAnalysis.boundaryEdgesCount + this.originalAnalysis.nonManifoldEdgesCount + this.originalAnalysis.invertedEdgesCount + this.originalAnalysis.degenerateTriangles) : 0;
      const deltaV = analysis.vertexCount - origV;
      const deltaT = analysis.triangleCount - origT;

      if (vStatDisplay) {
        vStatDisplay.innerHTML = `<span data-i18n="statBeforeLabel">${I18n.t('statBeforeLabel')}</span> <span>${origV.toLocaleString()}</span> &rarr; <span data-i18n="statAfterLabel">${I18n.t('statAfterLabel')}</span> <span style="font-weight: 700; color: var(--status-success);">${analysis.vertexCount.toLocaleString()}</span>`;
      }
      if (tStatDisplay) {
        tStatDisplay.innerHTML = `<span data-i18n="statBeforeLabel">${I18n.t('statBeforeLabel')}</span> <span>${origT.toLocaleString()}</span> &rarr; <span data-i18n="statAfterLabel">${I18n.t('statAfterLabel')}</span> <span style="font-weight: 700; color: var(--status-success);">${analysis.triangleCount.toLocaleString()}</span>`;
      }
      if (errStatDisplay) {
        errStatDisplay.innerHTML = `<span data-i18n="statBeforeLabel">${I18n.t('statBeforeLabel')}</span> <span>${origErrors === 0 ? I18n.t('cleanBadge') : I18n.t('errorsCountLabel', { count: origErrors })}</span> &rarr; <span data-i18n="statAfterLabel">${I18n.t('statAfterLabel')}</span> <span style="font-weight: 700; color: var(--status-success);">${I18n.t('cleanStatusLabel')}</span>`;
      }

      if (vDelta) {
        vDelta.style.display = 'inline-block';
        vDelta.textContent = (deltaV >= 0 ? '+' : '') + deltaV.toLocaleString();
        vDelta.style.background = 'var(--status-success-bg)';
        vDelta.style.color = 'var(--status-success)';
        vDelta.style.borderColor = 'var(--status-success-border)';
      }
      if (tDelta) {
        tDelta.style.display = 'inline-block';
        tDelta.textContent = (deltaT >= 0 ? '+' : '') + deltaT.toLocaleString();
        tDelta.style.background = 'var(--status-success-bg)';
        tDelta.style.color = 'var(--status-success)';
        tDelta.style.borderColor = 'var(--status-success-border)';
      }

      if (vNote) { vNote.textContent = I18n.t('vNotePost'); vNote.classList.add('ok-line'); }
      if (tNote) { tNote.textContent = I18n.t('tNotePost'); tNote.classList.add('ok-line'); }
      if (errNote) { errNote.textContent = I18n.t('errorsNotePost'); errNote.classList.add('ok-line'); }

      if (errBadge) {
        errBadge.style.background = 'var(--status-success-bg)';
        errBadge.style.color = 'var(--status-success)';
        errBadge.style.borderColor = 'var(--status-success-border)';
        errBadge.classList.add('ok');
        errBadge.textContent = '100% Manifold';
      }
      if (statusPill) {
        statusPill.className = 'status-pill good';
        statusPill.innerHTML = `<span>${I18n.t('statusPostRepair')}</span>`;
      }

      // Update Pipeline Step
      document.getElementById('pipeAnalyze')?.classList.add('done');
      document.getElementById('pipeRepair')?.classList.add('done');
      document.getElementById('pipeExport')?.classList.add('active');
    }

    // Bounding Box
    document.getElementById('metricDimX').textContent = analysis.dimensions.x.toFixed(1);
    document.getElementById('metricDimY').textContent = analysis.dimensions.y.toFixed(1);
    document.getElementById('metricDimZ').textContent = analysis.dimensions.z.toFixed(1);

    // Volume & Area
    document.getElementById('metricVolume').textContent = `${analysis.volumeCm3.toFixed(2)} cm³`;
    document.getElementById('metricArea').textContent = `${analysis.surfaceAreaCm2.toFixed(2)} cm²`;

    // 3D Printability Verdict Assessment
    const isClean = analysis.isWatertight && analysis.isManifold && analysis.boundaryEdgesCount === 0 && analysis.nonManifoldEdgesCount === 0 && analysis.invertedEdgesCount === 0 && analysis.degenerateTriangles === 0;
    // a repaired model counts as ready only when it is really closed: no open edges and no edge shared by 3+ faces (the old rule said yes after every repair)
    const isPrintReady = isOriginal ? isClean : (analysis.boundaryEdgesCount === 0 && analysis.nonManifoldEdgesCount === 0);

    const printCard = document.getElementById('printabilityCard');
    const printBadge = document.getElementById('printabilityBadge');
    const printDescText = document.getElementById('printabilityDescText');
    const reasonsList = document.getElementById('printabilityReasonsList');

    if (printCard && printBadge && printDescText && reasonsList) {
      if (isPrintReady) {
        printCard.className = 'printability-card ready';
        printBadge.className = 'printability-badge good';
        printBadge.innerHTML = `
          <svg viewBox="0 0 20 20" fill="currentColor" width="15" height="15">
            <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>
          </svg>
          <span>${I18n.t('printReadyTitle')}</span>
        `;
        printDescText.textContent = I18n.t('printReadyDesc');

        let readyHTML = '';
        readyHTML += `<div class="reason-item good"><span>${I18n.t('checklistSlicers')}</span></div>`;
        readyHTML += `<div class="reason-item good"><span>${I18n.t('checklistWatertight')}</span></div>`;
        
        if (analysis.nonManifoldEdgesCount > 0) {
          readyHTML += `<div class="reason-item good" style="color: #93c5fd;"><span>${I18n.t('repairedNoteNonManifold', { count: analysis.nonManifoldEdgesCount })}</span></div>`;
        }
        if (analysis.invertedEdgesCount > 0) {
          readyHTML += `<div class="reason-item good" style="color: #93c5fd;"><span>${I18n.t('repairedNoteNormals', { count: analysis.invertedEdgesCount })}</span></div>`;
        }
        if (analysis.boundaryEdgesCount === 0) {
          readyHTML += `<div class="reason-item good"><span>${I18n.t('repairedNoteHoles')}</span></div>`;
        }
        reasonsList.innerHTML = readyHTML;
      } else {
        printCard.className = 'printability-card not-ready';
        printBadge.className = 'printability-badge warning';
        printBadge.innerHTML = `
          <svg viewBox="0 0 20 20" fill="currentColor" width="15" height="15">
            <path fill-rule="evenodd" d="M11.3 1.046A1 1 0 0112 2v5h4a1 1 0 01.82 1.573l-7 10A1 1 0 018 18v-5H4a1 1 0 01-.82-1.573l7-10a1 1 0 011.12-.381z" clip-rule="evenodd"/>
          </svg>
          <span>${I18n.t('printNotReadyTitle')}</span>
        `;
        printDescText.textContent = I18n.t('printNotReadyDesc');

        let reasonsHTML = '';
        if (analysis.boundaryEdgesCount > 0) {
          reasonsHTML += `<div class="reason-item bad"><span>${I18n.t('reasonHoles', { count: analysis.boundaryEdgesCount })}</span></div>`;
        }
        if (analysis.nonManifoldEdgesCount > 0) {
          reasonsHTML += `<div class="reason-item bad"><span>${I18n.t('reasonNonManifold', { count: analysis.nonManifoldEdgesCount })}</span></div>`;
        }
        if (analysis.invertedEdgesCount > 0) {
          reasonsHTML += `<div class="reason-item bad"><span>${I18n.t('reasonNormals', { count: analysis.invertedEdgesCount })}</span></div>`;
        }
        if (analysis.degenerateTriangles > 0) {
          reasonsHTML += `<div class="reason-item bad"><span>${I18n.t('reasonDegenerates', { count: analysis.degenerateTriangles })}</span></div>`;
        }
        reasonsList.innerHTML = reasonsHTML;
      }
    }

    // Issues list
    this.updateIssueRow('issueOpenEdges', analysis.boundaryEdgesCount, I18n.t('issueOpenEdges'), 'issueOpenEdges', isOriginal);
    this.updateIssueRow('issueNonManifold', analysis.nonManifoldEdgesCount, I18n.t('issueNonManifold'), 'issueNonManifold', isOriginal);
    this.updateIssueRow('issueInverted', analysis.invertedEdgesCount, I18n.t('issueInverted'), 'issueInverted', isOriginal);
    this.updateIssueRow('issueDegenerates', analysis.degenerateTriangles, I18n.t('issueDegenerates'), 'issueDegenerates', isOriginal);
    this.updateUnitScaleRow(analysis.unitScale, isOriginal);
    this.updateOverhangRow(analysis.overhangs, isOriginal);
    this.updateOverhangMetricsUI(analysis.overhangs);
    this.updateShellsRow(analysis, geometry, isOriginal);

    // Update error visualizer in 3D viewport
    if (isOriginal) {
      this.viewer.setErrorHighlights(analysis.errorLines);
    }
    if (this.viewer && analysis.overhangs && analysis.overhangs.overhangTrianglesBuffer) {
      this.viewer.setOverhangHighlights(
        analysis.overhangs.overhangTrianglesBuffer,
        analysis.overhangs.overhangColorsBuffer
      );
    } else if (this.viewer) {
      this.viewer.clearOverhangHighlights();
    }

    // Update Material estimates
    this.updateMaterialMetrics();
  }

  updateIssueRow(id, count, label, issueKey, isOriginal = true) {
    const el = document.getElementById(id);
    if (!el) return;

    const isExpanded = el.classList.contains('expanded');
    const isError = count > 0;
    el.className = `issue-item ${isError ? 'error' : 'success'} ${isExpanded ? 'expanded' : ''}`;

    const problemText = I18n.t(`${issueKey}DescProblem`);
    const solutionText = I18n.t(`${issueKey}DescSolution`);
    const problemLabel = I18n.t('problemLabel');
    const solutionLabel = I18n.t('solutionLabel');
    const fixBtnText = I18n.t('fixWithAutoRepairBtn');

    el.innerHTML = `
      <div class="issue-header">
        <span class="issue-name">
          ${isError 
            ? '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clip-rule="evenodd"></path></svg>'
            : '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"></path></svg>'
          }
          ${label}
        </span>
        <div class="issue-count-wrapper">
          <span class="issue-count" ${!isError ? 'style="color: var(--status-success);"' : ''}>${isError ? count : I18n.t('cleanBadge')}</span>
          <svg class="issue-chevron" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clip-rule="evenodd"/>
          </svg>
        </div>
      </div>
      <div class="issue-detail-drawer">
        <div class="issue-info-block ${isError ? 'problem' : ''}">
          <div class="issue-info-title">${problemLabel}</div>
          <div>${problemText}</div>
        </div>
        <div class="issue-info-block solution">
          <div class="issue-info-title">${solutionLabel}</div>
          <div>${solutionText}</div>
        </div>
        ${isOriginal && isError ? `
          <button type="button" class="btn btn-primary btn-mini btn-quick-fix" data-action="auto-repair" data-stop>
            ${fixBtnText}
          </button>
        ` : ''}
      </div>
    `;

    // Click handler to expand/collapse
    if (!el.dataset.bound) {
      el.dataset.bound = 'true';
      el.addEventListener('click', (e) => {
        if (e.target.closest('.btn-quick-fix')) return;
        el.classList.toggle('expanded');
      });
    }
  }

  /* =====================================================================
     PARTS (separate shells): compact row on the left, full workspace in the "Teile" tab on the right
     ===================================================================== */
  shellHex(s) {
    return '#' + new THREE.Color().setHSL((s * 0.137 + 0.55) % 1, 0.7, 0.55).getHexString();
  }

  updateShellsRow(analysis, geometry, isOriginal = true) {
    const count = analysis.shellCount || 0;
    const multi = count > 1;
    const prevGeom = this._shellCtx && this._shellCtx.geometry;
    this._shellCtx = { analysis, geometry, isOriginal };
    if (!this.selectedShells || prevGeom !== geometry) { this.selectedShells = new Set(); this.hoverShell = -1; }

    // A freshly loaded model with several parts: color them, show numbers and open the "Teile" tab
    let justDetected = false;
    if (this.shellAutoPending) {
      this.shellAutoPending = false;
      if (multi) {
        this.shellViewOn = true;
        this.shellLabelsOn = count <= 40;
        justDetected = true;
        if (!this.lastSourceObjects) this.showToast(I18n.t('toastShellsDetected', { count }), 'info');
      }
    }
    if (!multi) { this.shellViewOn = false; this.selectedShells = new Set(); }
    if (this.shellLabelsOn === undefined) this.shellLabelsOn = true;

    this.viewer.setShellView(this.shellViewOn, geometry, analysis.vertexShell, { selected: this.selectedShells, hover: this.hoverShell });
    this.applyShellLabels();

    // --- compact row in the left issue list ---
    const el = document.getElementById('issueShells');
    if (el) {
      el.className = `issue-item ${multi ? 'warning' : 'success'} shell-summary-row`;
      el.innerHTML = `
        <div class="issue-header">
          <span class="issue-name">
            ${multi
              ? '<svg width="14" height="14" viewBox="0 0 20 20" fill="#f59e0b"><path fill-rule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clip-rule="evenodd"></path></svg>'
              : '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"></path></svg>'}
            ${I18n.t('issueShells')}
          </span>
          <div class="issue-count-wrapper">
            <span class="issue-count" style="${multi ? 'color:#f59e0b;' : 'color:var(--status-success);'}">${multi ? I18n.t('shellsCountLabel', { count }) : I18n.t('shellsSingle')}</span>
          </div>
        </div>
        ${multi ? `<div class="shell-summary-hint">${I18n.t('shellsLeftHint')}</div>` : ''}`;
      el.style.cursor = multi ? 'pointer' : '';
      if (multi) { el.setAttribute('role', 'button'); el.tabIndex = 0; } else { el.removeAttribute('role'); el.removeAttribute('tabindex'); }
      if (!el.dataset.bound) {
        el.dataset.bound = 'true';
        const open = () => { if (this._shellCtx && this._shellCtx.analysis.shellCount > 1) this.openShellsTab(); };
        el.addEventListener('click', open);
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      }
    }

    // --- tab badge ---
    const badge = document.getElementById('shellsTabBadge');
    if (badge) { badge.hidden = !multi; badge.textContent = count > 99 ? '99+' : String(count); }

    // --- info in the repair tab: loose parts are not joined by auto-repair ---
    const info = document.getElementById('partsInfo');
    if (info) {
      info.hidden = !multi;
      const ti = document.getElementById('partsInfoTitle');
      if (ti) ti.textContent = I18n.t('partsInfoTitle', { count });
      if (!info.dataset.bound) {
        info.dataset.bound = 'true';
        document.getElementById('btnPartsInfoOpen')?.addEventListener('click', () => this.openShellsTab());
      }
    }
    if (badge) badge.classList.toggle('pulse', multi && !this._shellsTabSeen);

    this.renderShellsPanel();
    if (justDetected) this.openShellsTab(false);
  }

  openShellsTab(scroll = true) {
    this.switchSidebarTab('shells');
    if (!scroll) return;
    const mobileToolsBtn = document.getElementById('mobileTabBtnTools');
    if (mobileToolsBtn && mobileToolsBtn.offsetParent !== null) mobileToolsBtn.click();
    document.getElementById('tools-section')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  applyShellLabels() {
    const ctx = this._shellCtx;
    if (!ctx) return;
    const a = ctx.analysis;
    const show = this.shellViewOn && this.shellLabelsOn && a.shellCount > 1 && a.shellCount <= 60;
    this.viewer.setShellLabels(show ? a.shells.map((s) => ({ index: s.index, label: String(s.index + 1), center: s.center })) : null, ctx.geometry);
    this.viewer.setActiveShellLabel(this.selectedShells, this.hoverShell);
  }

  /** Selection / hover changed: update 3D highlight and the panel */
  onShellSelectionChanged(scrollToShell = -1) {
    this.viewer.setShellHighlight(this.selectedShells, this.hoverShell);
    this.viewer.setActiveShellLabel(this.selectedShells, this.hoverShell);
    this.renderShellsPanel(scrollToShell);
  }

  toggleShell(i) {
    if (this.selectedShells.has(i)) this.selectedShells.delete(i); else this.selectedShells.add(i);
  }

  onShellPick(i, ev) {
    const ctx = this._shellCtx;
    if (!ctx || !this.shellViewOn || ctx.analysis.shellCount < 2) return;
    const multi = !!(ev && (ev.ctrlKey || ev.metaKey));
    if (i < 0) { if (multi || !this.selectedShells.size) return; this.selectedShells.clear(); this.onShellSelectionChanged(); return; }
    if (multi) this.toggleShell(i);
    else if (this.selectedShells.size === 1 && this.selectedShells.has(i)) this.selectedShells.clear();
    else this.selectedShells = new Set([i]);
    this.shellFilter = 'all';
    this.onShellSelectionChanged(i);
  }

  setShellHover(i) {
    if (this.hoverShell === i) return;
    this.hoverShell = i;
    this.viewer.setShellHighlight(this.selectedShells, i);
    this.viewer.setActiveShellLabel(this.selectedShells, i);
  }

  renderShellsPanel(scrollToShell = -1) {
    const host = document.getElementById('shellsPanel');
    if (!host) return;
    const ctx = this._shellCtx;
    if (!ctx) { host.innerHTML = ''; return; }
    const a = ctx.analysis;
    const count = a.shellCount || 0;
    const multi = count > 1;
    const t = (k, v) => I18n.t(k, v);
    const prevScroll = host.querySelector('.shell-list-scroll');
    const keepTop = prevScroll ? prevScroll.scrollTop : 0;
    const busy = !!this.shellBusy;

    if (!multi) {
      host.innerHTML = `
        <div class="shells-status ok"><div class="shells-status-title">✓ ${t('shellsHeadSingle')}</div>
        <p class="shells-lead">${t('shellsLeadSingle')}</p></div>`;
      return;
    }

    const sel = this.selectedShells;
    const splinterSet = new Set(MeshAnalyzer.findSplinterShells(a));
    const openShells = a.shells.filter((s) => !s.closed);
    const smallCount = splinterSet.size;
    const filter = this.shellFilter || 'all';
    let rows = a.shells;
    if (filter === 'open') rows = openShells;
    else if (filter === 'small') rows = a.shells.filter((s) => splinterSet.has(s.index));
    const MAX = 200;
    const fmt = (n) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString();
    const showColors = !!this.shellViewOn;

    const rowHtml = rows.slice(0, MAX).map((s) => {
      const on = sel.has(s.index);
      return `<div class="shell-item ${on ? 'selected' : ''} ${s.closed ? '' : 'is-open'}" role="checkbox" aria-checked="${on}" tabindex="0" data-shell="${s.index}">
        <span class="shell-check" aria-hidden="true">${on ? '✓' : ''}</span>
        <span class="shell-swatch" style="background:${showColors ? this.shellHex(s.index) : 'var(--border-default)'}"></span>
        <span class="shell-item-main">
          <span class="shell-item-title">${t('shellsRowTitle', { n: s.index + 1 })}
            <span class="shell-badge ${s.closed ? 'closed' : 'open'}">${s.closed ? t('shellsBadgeClosed') : t('shellsBadgeOpen')}</span></span>
          <span class="shell-item-meta">${t('shellsRowMeta', { x: fmt(s.size.x), y: fmt(s.size.z), z: fmt(s.size.y), tris: s.triangles.toLocaleString(), vol: fmt(s.volumeMm3 / 1000) })}</span>
        </span></div>`;
    }).join('');

    const selOpen = [...sel].filter((i) => a.shells[i] && !a.shells[i].closed).sort((x, y) => x - y);
    const unionLabel = sel.size >= 2 ? t('shellsActUnionSel', { n: sel.size }) : t('shellsActUnionAll', { n: count });
    const canDelete = sel.size > 0 && sel.size < count;
    const tol = this.shellWeldTol || '0.05';
    const chip = (key, label) => `<button type="button" class="shell-chip ${filter === key ? 'active' : ''}" data-act="filter" data-filter="${key}">${label}</button>`;

    host.innerHTML = `
      <div class="shells-status warn">
        <div class="shells-status-title"><svg class="ic" aria-hidden="true" focusable="false"><use href="#i-warn"/></svg> ${t('shellsHeadMulti', { count })}</div>
        <p class="shells-lead">${t('shellsLead')}</p>
        <details class="shells-how"><summary>${t('shellsHowTitle')}</summary>
          <ol><li>${t('shellsStep1')}</li><li>${t('shellsStep2')}</li><li>${t('shellsStep3')}</li></ol></details>
      </div>

      <div class="shells-toolbar">
        <button type="button" class="shell-toggle ${showColors ? 'on' : ''}" data-act="toggleColors" aria-pressed="${showColors}"><svg class="ic" aria-hidden="true" focusable="false"><use href="#i-palette"/></svg> ${t('shellsShowColors')}</button>
        <button type="button" class="shell-toggle ${this.shellLabelsOn ? 'on' : ''}" data-act="toggleLabels" aria-pressed="${!!this.shellLabelsOn}" ${count > 60 || !showColors ? 'disabled' : ''}>${t('shellsShowLabels')}</button>
      </div>

      <div class="shell-chips">
        ${chip('all', t('shellsFilterAll', { n: count }))}
        ${openShells.length ? chip('open', t('shellsFilterOpen', { n: openShells.length })) : ''}
        ${smallCount ? chip('small', t('shellsFilterSmall', { n: smallCount })) : ''}
      </div>

      <p class="shells-multi-hint">${t((window.matchMedia && matchMedia('(pointer: coarse)').matches) ? 'shellsMultiHintTouch' : 'shellsMultiHint')}</p>
      <div class="shell-selbar">
        <span class="shell-selcount">${sel.size ? t('shellsSelCount', { n: sel.size }) : t('shellsSelNone')}</span>
        <span class="shell-selbtns">
          <button type="button" class="shell-link" data-act="selAll">${t('shellsSelAll')}</button>
          <button type="button" class="shell-link" data-act="selNone" ${sel.size ? '' : 'disabled'}>${t('shellsSelClear')}</button>
          <button type="button" class="shell-link" data-act="selInvert">${t('shellsSelInvert')}</button>
        </span>
      </div>

      <div class="shell-list-scroll" role="group" aria-label="${t('issueShells')}">
        ${rows.length ? rowHtml : `<div class="shell-empty">${t('shellsEmptyFilter')}</div>`}
        ${rows.length > MAX ? `<div class="shell-empty">${t('shellsMoreHidden', { count: rows.length - MAX, max: MAX })}</div>` : ''}
      </div>

      ${selOpen.length ? `<div class="shells-warning"><svg class="ic" aria-hidden="true" focusable="false"><use href="#i-warn"/></svg> ${t('shellsOpenWarn', { parts: selOpen.slice(0, 6).map((i) => i + 1).join(', ') + (selOpen.length > 6 ? ' …' : '') })}
        <span class="shells-warning-btns"><button type="button" class="btn btn-secondary btn-mini" data-act="repairParts" ${busy ? 'disabled' : ''}>${t('shellsRepairParts', { n: selOpen.length })}</button>
        <button type="button" class="shell-link" data-act="goRepair">${t('shellsGoRepair')} →</button></span></div>` : ''}

      <div class="shells-actions">
        <button type="button" class="btn btn-primary" data-act="union" ${busy ? 'disabled' : ''}>${busy ? t('shellsBusy') : '<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-dna"/></svg> ' + unionLabel}</button>
        <button type="button" class="btn btn-secondary" data-act="delete" ${canDelete && !busy ? '' : 'disabled'}><svg class="ic" aria-hidden="true" focusable="false"><use href="#i-trash"/></svg> ${t('shellsActDelete', { n: sel.size })}</button>
      </div>
      <p class="shells-note">${t('shellsOverlapNote')}</p>

      ${this.partMoveHtml(t, sel.size, busy)}

      <div class="shells-tools">
        <div class="shells-tools-title">${t('shellsToolsTitle')}</div>
        <div class="shells-tools-row">
          <label for="shellWeldTol">${t('shellsWeldLabel')}</label>
          <select id="shellWeldTol" data-act="tol">${['0.01', '0.05', '0.1', '0.5'].map((v) => `<option value="${v}" ${v === tol ? 'selected' : ''}>${v} mm</option>`).join('')}</select>
          <button type="button" class="btn btn-secondary btn-mini" data-act="weld" ${busy ? 'disabled' : ''}>${t('btnShellsWeld')}</button>
        </div>
        <button type="button" class="btn btn-secondary btn-mini" data-act="clean" ${smallCount && !busy ? '' : 'disabled'}>${t('btnShellsClean', { count: smallCount })}</button>
      </div>`;

    const scroller = host.querySelector('.shell-list-scroll');
    if (scroller) {
      scroller.scrollTop = keepTop;
      if (scrollToShell >= 0) {
        const item = scroller.querySelector(`[data-shell="${scrollToShell}"]`);
        if (item) scroller.scrollTop = Math.max(0, item.offsetTop - scroller.offsetTop - scroller.clientHeight / 2 + item.offsetHeight / 2);
      }
    }
    this.bindShellsPanel(host);
  }

  bindShellsPanel(host) {
    if (host.dataset.bound) return;
    host.dataset.bound = 'true';
    const itemOf = (e) => e.target.closest && e.target.closest('.shell-item');

    host.addEventListener('toggle', (e) => { if (e.target.classList && e.target.classList.contains('parts-move')) this.partMove.open = e.target.open; }, true);
    host.addEventListener('click', (e) => {
      const item = itemOf(e);
      if (item) { this.toggleShell(Number(item.dataset.shell)); this.onShellSelectionChanged(); return; }
      const btn = e.target.closest('[data-act]');
      if (!btn || btn.tagName === 'SELECT' || btn.disabled) return;
      const a = this._shellCtx && this._shellCtx.analysis;
      switch (btn.dataset.act) {
        case 'filter': this.shellFilter = btn.dataset.filter; this.renderShellsPanel(); break;
        case 'toggleColors': this.shellViewOn = !this.shellViewOn; this.runAnalysis(this.analyzedGeometry, this.analyzedIsOriginal); break;
        case 'toggleLabels': this.shellLabelsOn = !this.shellLabelsOn; this.applyShellLabels(); this.renderShellsPanel(); break;
        case 'selAll': if (a) { this.selectedShells = new Set(a.shells.map((s) => s.index)); this.onShellSelectionChanged(); } break;
        case 'selNone': this.selectedShells.clear(); this.onShellSelectionChanged(); break;
        case 'selInvert': if (a) { this.selectedShells = new Set(a.shells.map((s) => s.index).filter((i) => !this.selectedShells.has(i))); this.onShellSelectionChanged(); } break;
        case 'union': this.runUnionShells(); break;
        case 'delete': this.runDeleteSelectedShells(); break;
        case 'weld': this.runWeldShells(); break;
        case 'clean': this.runRemoveSplinters(); break;
        case 'goRepair': this.switchSidebarTab('repair'); break;
        case 'repairParts': this.runRepairShells(); break;
        case 'pmToggle': this.togglePartMove(); break;
        case 'pmMode': this.partMove.mode = btn.dataset.value; this.renderShellsPanel(); break;
        case 'pmStep': this.partMove.step = parseFloat(btn.dataset.value) || 1; this.renderShellsPanel(); break;
        case 'pmNudge': this.nudgeParts(btn.dataset.axis, Number(btn.dataset.dir)); break;
        case 'pmRot': this.partOp((pos, nrm, vs, sel) => rotateParts(pos, nrm, vs, sel, btn.dataset.axis, Number(btn.dataset.deg || 90))); break;
        case 'pmDrop': this.partOp((pos, nrm, vs, sel) => dropPartsToBed(pos, vs, sel)); break;
        case 'pmCenter': this.partOp((pos, nrm, vs, sel) => centerPartsOnBed(pos, vs, sel)); break;
        case 'pmArrange': this.partOp((pos, nrm, vs, sel, count) => { arrangeParts(pos, vs, count, 5); }, true); break;
        case 'pmUndo': this.undoPartEdit(); break;
        default: break;
      }
    });
    host.addEventListener('keydown', (e) => {
      const item = itemOf(e);
      if (item && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        const i = Number(item.dataset.shell);
        this.toggleShell(i); this.onShellSelectionChanged();
        host.querySelector(`[data-shell="${i}"]`)?.focus({ preventScroll: true });
      }
    });
    host.addEventListener('change', (e) => { if (e.target.id === 'shellWeldTol') this.shellWeldTol = e.target.value; });
    host.addEventListener('mouseover', (e) => { const item = itemOf(e); this.setShellHover(item ? Number(item.dataset.shell) : -1); });
    host.addEventListener('mouseleave', () => this.setShellHover(-1));
    host.addEventListener('focusin', (e) => { const item = itemOf(e); if (item) this.setShellHover(Number(item.dataset.shell)); });
    host.addEventListener('focusout', () => this.setShellHover(-1));
  }

  /**
   * Store a geometry edited by the parts tools as the "repaired" result (Vorher/Nachher comparison keeps working)
   */
  applyShellResult(newGeom) {
    this.repairedGeometry = newGeom;
    this.baseFullDetailGeometry = newGeom.clone();
    this.hasAutoRepaired = true;
    this.updateDecimateSliderLabel?.();
    this.viewer.setRepairedGeometry(newGeom);
    document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
      b.disabled = false;
      b.classList.toggle('active', b.dataset.mode === 'repaired');
    });
    this.currentMode = 'repaired';
    this.runAnalysis(newGeom, false);
    this.refreshHoleList?.();
  }

  setShellBusy(on) {
    this.shellBusy = on;
    this.renderShellsPanel();
  }

  /** Repair pages hold the split UI in inert <template data-mode-tpl>s. The first click on the "Teilen" tab puts it into the page and
   *  starts the cut mode without a reload, so the loaded model is taken over. */
  initLazySplit() {
    const tab = document.querySelector('a.mode-tab[data-mode="split"]');
    if (!tab) return;
    const load = () => import('./splitmode.js?v=2.0.0');
    tab.addEventListener('pointerenter', load, { once: true });
    /** puts the split UI into the page and starts the split mode (also for a project file that is opened on the repair page) */
    this.ensureSplitMode = async () => {
      if (this.splitMode) return this.splitMode;
      const { SplitMode } = await load();
      document.querySelectorAll('template[data-mode-tpl]').forEach((t) => t.replaceWith(t.content));
      I18n.applyLanguage(I18n.currentLang);
      this.splitMode = new SplitMode(this);
      return this.splitMode;
    };
    tab.addEventListener('click', async (e) => {
      if (this.splitMode || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      try {
        await this.ensureSplitMode();
        this.splitMode.applyMode('split', { push: true });
      } catch (err) {
        console.error('split mode failed', err);
        // a reload would throw away the loaded model: only switch pages when nothing is loaded
        if (this.originalGeometry || this.repairedGeometry) this.showToast(I18n.t('toastSplitFail'), 'error');
        else window.location.href = tab.href;
      }
    });
  }

  /** Delegated click actions (data-action / data-click) instead of inline onclick handlers, so the CSP can forbid inline scripts. */
  initActions() {
    document.addEventListener('click', (e) => {
      const el = e.target.closest && e.target.closest('[data-action], [data-click]');
      if (!el || el.disabled) return;
      if (el.hasAttribute('data-stop')) e.stopPropagation();
      if (el.dataset.click) { document.getElementById(el.dataset.click)?.click(); return; }
      switch (el.dataset.action) {
        case 'drop-to-bed': this.runDropToBed(); break;
        case 'center-on-bed': this.runCenterOnBed(); break;
        case 'rotate': this.runRotate(el.dataset.axis); break;
        case 'scale': { const f = parseFloat(el.dataset.factor); if (f > 0) this.applyScale(f, el.dataset.reason); break; }
        case 'auto-repair': this.runAutoRepair(); break;
        case 'overhang': this.openOverhangDrawer(); this.toggleOverhangView(true); break;
        default: break;
      }
    }, true);
  }

  // ---------------------------------------------------------------- move / rotate single parts
  partMoveHtml(t, selCount, busy) {
    const pm = this.partMove, off = selCount === 0 || busy ? 'disabled' : '';
    if (pm.open === undefined) pm.open = window.innerWidth > 768;
    const seg = (act, items, cur, label) => `<div class="seg seg-small seg-compact" role="radiogroup" aria-label="${label}">${items.map(([v, text]) =>
      `<button type="button" role="radio" aria-checked="${String(cur) === String(v)}" data-act="${act}" data-value="${v}">${text}</button>`).join('')}</div>`;
    const axis = (ax, name, hint) => `<div class="pm-axis" role="group" aria-label="${hint}">
        <span class="pm-axis-name">${name}<small>${hint}</small></span>
        <span class="pm-pair">
          <button type="button" class="pm-btn" data-act="pmNudge" data-axis="${ax}" data-dir="-1" aria-label="${name} ${hint} −" ${off}>−</button>
          <button type="button" class="pm-btn" data-act="pmNudge" data-axis="${ax}" data-dir="1" aria-label="${name} ${hint} +" ${off}>+</button>
        </span></div>`;
    const rot = (ax) => `<button type="button" class="pm-btn" data-act="pmRot" data-axis="${ax}" data-deg="90" aria-label="${t('partsRotate')} 90° ${ax.toUpperCase()}" ${off}>↻ ${ax.toUpperCase()}</button>`;
    return `<details class="tool-section tool-card parts-move" ${pm.open ? 'open' : ''}>
      <summary>
        <span class="tc-title">${t('partsMoveTitle')}${selCount ? ` <span class="count-pill">${selCount}</span>` : ''}</span>
        <span class="tc-sub">${selCount ? t('partsMoveSel', { n: selCount }) : t('partsMoveNeedSel')}</span>
      </summary>
      <div class="tc-body stack">
        <button type="button" class="pm-drag ${pm.on ? 'on' : ''}" data-act="pmToggle" aria-pressed="${pm.on}" ${this.shellViewOn ? '' : 'disabled'}>
          <span class="pm-drag-dot" aria-hidden="true"></span>${t('partsMoveDrag')}</button>
        ${pm.on ? `${seg('pmMode', [['plane', t('partsDragPlane')], ['height', t('partsDragHeight')]], pm.mode, t('partsDragWhere'))}
          <span class="hint">${t('partsDragHint')}</span>` : ''}
        <div class="pm-head"><span class="field-label">${t('partsStep')}</span></div>
        ${seg('pmStep', [[0.1, '0,1'], [1, '1'], [5, '5'], [10, '10']], pm.step, t('partsStep'))}
        <div class="pm-axes">${axis('x', 'X', t('partsAxisX'))}${axis('z', 'Z', t('partsAxisZ'))}${axis('y', 'Y', t('partsAxisY'))}</div>
        <div class="pm-head"><span class="field-label">${t('partsRotate')} 90°</span></div>
        <div class="pm-row3">${rot('x')}${rot('y')}${rot('z')}</div>
        <div class="pm-row2">
          <button type="button" class="pm-btn" data-act="pmDrop" ${off}>${t('partsDrop')}</button>
          <button type="button" class="pm-btn" data-act="pmCenter" ${off}>${t('partsCenter')}</button>
          <button type="button" class="pm-btn" data-act="pmArrange" ${busy ? 'disabled' : ''}>${t('partsArrange')}</button>
          <button type="button" class="pm-btn" data-act="pmUndo" ${this.partUndoDepth() && !busy ? '' : 'disabled'}>↶ ${t('partsUndo')}</button>
        </div>
      </div>
    </details>`;
  }

  partUndoDepth() {
    const u = this._partUndo, ctx = this._shellCtx;
    return u && ctx && u.geometry === ctx.geometry ? u.stack.length : 0;
  }

  /** Part of every triangle / vertex, including the slivers the analysis left unassigned. Cached per analysis. */
  partState() {
    const ctx = this._shellCtx;
    if (this._partStateFor === ctx.analysis) return this._partStateCache;
    const g = ctx.geometry, a = ctx.analysis;
    const r = resolveParts(g.getAttribute('position').array, g.index ? g.index.array : null, a.triangleShell, a.vertexShell, a.shells.map((s) => [s.center.x, s.center.y, s.center.z]));
    this._partStateFor = a; this._partStateCache = r;
    return r;
  }

  /**
   * Makes sure the shown model is an editable copy (the untouched original stays for the before/after view) in which no vertex
   * is shared between two parts (otherwise moving one part would drag triangles of the other along). Returns the geometry or null.
   */
  ensureEditableParts() {
    let ctx = this._shellCtx;
    if (!ctx) return null;
    // Work on plain arrays: drop collapsed slivers (they show up as thin lines between moved parts), then un-share vertices
    const g0 = ctx.geometry, n0 = g0.getAttribute('normal');
    let P = g0.getAttribute('position').array, N = n0 ? n0.array : null, I = g0.index ? g0.index.array : null;
    let TS = ctx.analysis.triangleShell, changed = false, removed = 0;
    const dropped = dropUnassignedTriangles(P, N, I, TS);
    if (dropped.removed) { P = dropped.positions; N = dropped.normals; I = dropped.index; removed = dropped.removed; changed = true; TS = TS.filter((s) => s >= 0); }
    if (I) {
      // after the drop the part of every triangle is known; shared vertices get one copy per part
      const sp = splitVerticesByPart(P, N, I, TS);
      if (sp.added) { P = sp.positions; N = sp.normals; I = sp.index; changed = true; }
    }
    if (ctx.isOriginal || changed) {
      const keep = new Set(this.selectedShells || []);
      let g;
      if (changed) {
        g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(P, 3));
        if (N) g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
        if (I) g.setIndex(new THREE.BufferAttribute(I, 1));
      } else g = g0.clone();
      this.applyShellResult(g); // vertices keep their order, so the part indices stay valid
      ctx = this._shellCtx;
      if (!ctx || ctx.isOriginal) return null;
      this.selectedShells = keep; // the re-analysis for the copy cleared the selection
      this.viewer.setShellHighlight(keep, this.hoverShell);
      this.viewer.setActiveShellLabel?.(keep, this.hoverShell);
      if (removed) this.showToast(I18n.t('partsSliversRemoved', { count: removed }), 'info');
    }
    return ctx.geometry;
  }

  togglePartMove() {
    if (!this.partMove.on && !this.ensureEditableParts()) return;
    this.partMove.on = !this.partMove.on;
    this.renderShellsPanel();
    if (this.partMove.on) this.showToast(I18n.t('partsDragOn'), 'info');
  }

  snapshotParts() {
    const ctx = this._shellCtx; if (!ctx) return;
    if (!this._partUndo || this._partUndo.geometry !== ctx.geometry) this._partUndo = { geometry: ctx.geometry, stack: [] };
    const g = ctx.geometry, n = g.getAttribute('normal');
    const verts = g.getAttribute('position').count;
    while (this._partUndo.stack.length && verts * 24 * (this._partUndo.stack.length + 1) > 400e6) this._partUndo.stack.shift(); // bounded memory on huge models
    this._partUndo.stack.push({ pos: g.getAttribute('position').array.slice(), nrm: n ? n.array.slice() : null });
    if (this._partUndo.stack.length > 10) this._partUndo.stack.shift();
  }

  /** Runs op(positions, normals, vertexShell, partSet, shellCount) on the selected parts (or all of them) as one undo step. */
  partOp(op, allParts = false) {
    if (!this._shellCtx || this.shellBusy) return;
    if (!allParts && (!this.selectedShells || !this.selectedShells.size)) return;
    const g = this.ensureEditableParts(); if (!g) return;
    const a = this._shellCtx.analysis;
    const sel = allParts ? new Set(a.shells.map((s) => s.index)) : this.selectedShells;
    this.snapshotParts();
    const n = g.getAttribute('normal');
    op(g.getAttribute('position').array, n ? n.array : null, this.partState().vertexShell, sel, a.shellCount);
    const bed = this.bedHalf();
    this._partLimited = !!keepInBed(g.getAttribute('position').array, this.partState().vertexShell, sel, bed.x, bed.z);
    this.afterPartEdit();
  }

  /** Half size of the print bed in mm (real bed in cut mode, otherwise the 220 mm default grid) */
  bedHalf() {
    const d = this.viewer.bedDims;
    return { x: (d ? d.x : 220) / 2, z: (d ? d.z : 220) / 2 };
  }

  /** Height line + label for the selected parts (all parts when nothing is selected) while they move */
  showPartGuide(opts = { rebuild: true }) {
    const ctx = this._shellCtx; if (!ctx) return;
    const g = ctx.geometry;
    const sel = this.selectedShells && this.selectedShells.size ? this.selectedShells : new Set(ctx.analysis.shells.map((x) => x.index));
    this.viewer.updatePartGuide(g.getAttribute('position').array, this.partState().vertexShell, sel, {
      above: I18n.t('partsGuideAbove'),
      onBed: I18n.t('partsGuideOnBed'),
      limit: I18n.t('partsGuideLimit'),
    }, { ...opts, limited: opts.limited || this._partLimited });
    this._partLimited = false;
  }

  nudgeParts(axis, dir) {
    const d = (this.partMove.step || 1) * dir;
    this.partOp((pos, nrm, vs, sel) => movePartsBy(pos, vs, sel, axis === 'x' ? d : 0, axis === 'y' ? d : 0, axis === 'z' ? d : 0));
  }

  afterPartEdit() {
    const ctx = this._shellCtx; if (!ctx) return;
    const g = ctx.geometry;
    this.showPartGuide();
    this.viewer.suspendOverhangs();
    this.viewer.notifyGeometryMoved(g);
    this.baseFullDetailGeometry = g.clone();
    this.hasAutoRepaired = true;
    clearTimeout(this._partRefresh);
    this._partRefresh = setTimeout(() => { if (this._shellCtx && this._shellCtx.geometry === g) this.runAnalysis(g, false); }, 300);
    this.renderShellsPanel();
  }

  undoPartEdit() {
    const ctx = this._shellCtx, u = this._partUndo;
    if (!ctx || !u || u.geometry !== ctx.geometry || !u.stack.length) return;
    const snap = u.stack.pop(), g = ctx.geometry, n = g.getAttribute('normal');
    g.getAttribute('position').array.set(snap.pos);
    if (n && snap.nrm) n.array.set(snap.nrm);
    this.afterPartEdit();
  }

  runWeldShells() {
    const ctx = this._shellCtx;
    if (!ctx) return;
    const tol = parseFloat(this.shellWeldTol || '0.05');
    const before = ctx.analysis.shellCount;
    const welded = MeshRepairer.weldShells(ctx.geometry, tol);
    const after = MeshAnalyzer.analyze(welded).shellCount;
    if (after >= before) {
      this.showToast(I18n.t('toastShellsWeldNone'), 'info');
      return;
    }
    this.applyShellResult(welded);
    this.showToast(I18n.t('toastShellsWelded', { before, after }), 'success');
  }

  async runUnionShells() {
    const ctx = this._shellCtx;
    if (!ctx || this.shellBusy) return;
    const sel = this.selectedShells;
    const only = sel.size >= 2 ? new Set(sel) : null;
    const unionStart = Date.now();
    this.setShellBusy(true);
    this.beginLoading({ title: I18n.t('loadingUnionTitle'), desc: I18n.t('loadingUnionFacts', { n: only ? only.size : ctx.analysis.shellCount, tris: ctx.analysis.triangleCount.toLocaleString() }), pct: null });
    await this.nextPaint();
    try {
      const { unionShells } = await import('./csg.js?v=2.0.0');
      const res = await unionShells(ctx.geometry, ctx.analysis.triangleShell, ctx.analysis.shellCount, { only });
      if (res.nothing) {
        if (!res.notClosed.length) { this.shellBusy = false; this.showToast(I18n.t('toastShellsUnionNone'), 'info'); return; }
        // Show the user which parts are the problem
        this.selectedShells = new Set(res.notClosed);
        this.shellFilter = 'all';
        this.shellBusy = false;
        this.onShellSelectionChanged(res.notClosed[0]);
        this.showToast(I18n.t('toastShellsUnionOpen', { parts: res.notClosed.slice(0, 5).map((i) => i + 1).join(', ') + (res.notClosed.length > 5 ? ' …' : '') }), 'warning');
        return;
      }
      const before = ctx.analysis.shellCount;
      const after = MeshAnalyzer.analyze(res.geometry).shellCount;
      this.shellBusy = false;
      this.applyShellResult(res.geometry);
      if (res.notClosed && res.notClosed.length) this.showToast(I18n.t('toastShellsUnitedSkipped', { before, after, s: Math.round((Date.now() - unionStart) / 1000), tris: this.activeAnalysis.triangleCount.toLocaleString(), parts: res.notClosed.slice(0, 5).map((i) => i + 1).join(', ') + (res.notClosed.length > 5 ? ' …' : '') }), 'warning');
      else this.showToast(I18n.t('toastShellsUnited', { before, after, s: Math.round((Date.now() - unionStart) / 1000), tris: this.activeAnalysis.triangleCount.toLocaleString() }), 'success');
    } catch (err) {
      console.error('Union failed', err);
      const detail = (err && (err.message || err.name)) ? String(err.message || err.name).slice(0, 120) : String(err).slice(0, 60);
      const csp = /unsafe-eval|CompileError|Content Security/i.test(String(err && (err.message || err)));
      this.showToast(I18n.t(csp ? 'toastShellsUnionCsp' : 'toastShellsUnionFail') + (csp ? '' : ' [' + detail + ']'), 'error');
    } finally {
      await this.endLoading(300);
      if (this.shellBusy) this.setShellBusy(false);
    }
  }

  /** Sends the selected open parts (or all open ones) through the auto-repair one by one, then puts them back into the model */
  async runRepairShells() {
    const ctx = this._shellCtx;
    if (!ctx || this.shellBusy) return;
    const a = ctx.analysis;
    let list = [...this.selectedShells].filter((i) => a.shells[i] && !a.shells[i].closed);
    if (!list.length) list = a.shells.filter((x) => !x.closed).map((x) => x.index);
    if (!list.length) return;
    list.sort((x, y) => x - y);
    this.setShellBusy(true);
    this.beginLoading({ title: I18n.t('loadingRepairPartsTitle'), desc: I18n.t('loadingRepairParts', { i: 1, n: list.length }), pct: 0 });
    await this.nextPaint();
    try {
      const fixed = [];
      for (let k = 0; k < list.length; k++) {
        const sub = MeshRepairer.extractShell(ctx.geometry, a.triangleShell, list[k]);
        const rep = await MeshRepairer.autoRepairAsync(sub, { closeHoles: true, fixNormals: true, weldTolerance: 1e-4, timeoutMs: 120000 }, (key, pct) => {
          this.updateLoading({ pct: Math.round(((k + pct / 100) / list.length) * 100), desc: I18n.t('loadingRepairParts', { i: k + 1, n: list.length }) });
        });
        fixed.push(rep);
        await new Promise((r) => setTimeout(r, 0));
      }
      const rest = MeshRepairer.removeShells(ctx.geometry, a.triangleShell, list).toNonIndexed();
      const arrays = [rest.getAttribute('position').array, ...fixed.map((g) => g.getAttribute('position').array)];
      const total = arrays.reduce((s, x) => s + x.length, 0);
      const pos = new Float32Array(total);
      let off = 0;
      for (const x of arrays) { pos.set(x, off); off += x.length; }
      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      merged.computeVertexNormals();
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      const still = MeshAnalyzer.analyze(merged).shells.filter((x) => !x.closed).length;
      this.shellBusy = false;
      this.selectedShells = new Set();
      this.applyShellResult(merged);
      this.showToast(I18n.t(still ? 'toastRepairPartsSome' : 'toastRepairPartsDone', { count: list.length, open: still }), still ? 'warning' : 'success');
    } catch (err) {
      console.error('Part repair failed', err);
      this.showToast(I18n.t('toastRepairPartsFail'), 'error');
    } finally {
      await this.endLoading(300);
      if (this.shellBusy) this.setShellBusy(false);
    }
  }

  runDeleteSelectedShells() {
    const ctx = this._shellCtx;
    if (!ctx || !this.selectedShells.size) return;
    if (this.selectedShells.size >= ctx.analysis.shellCount) {
      this.showToast(I18n.t('toastShellsDeleteAll'), 'warning');
      return;
    }
    const n = this.selectedShells.size;
    const cleaned = MeshRepairer.removeShells(ctx.geometry, ctx.analysis.triangleShell, [...this.selectedShells]);
    this.applyShellResult(cleaned);
    this.showToast(I18n.t('toastShellsDeleted', { count: n }), 'success');
  }

  runRemoveSplinters() {
    const ctx = this._shellCtx;
    if (!ctx) return;
    const splinters = MeshAnalyzer.findSplinterShells(ctx.analysis);
    if (!splinters.length) {
      this.showToast(I18n.t('toastShellsCleanNone'), 'info');
      return;
    }
    const cleaned = MeshRepairer.removeShells(ctx.geometry, ctx.analysis.triangleShell, splinters);
    this.applyShellResult(cleaned);
    this.showToast(I18n.t('toastShellsCleaned', { count: splinters.length }), 'success');
  }

  updateUnitScaleRow(unitScale, isOriginal = true) {
    const el = document.getElementById('issueUnitScale');
    if (!el) return;

    const isExpanded = el.classList.contains('expanded');
    const isAnomaly = unitScale && unitScale.isAnomaly;
    el.className = `issue-item ${isAnomaly ? 'warning' : 'success'} ${isExpanded ? 'expanded' : ''}`;

    const label = I18n.t('issueUnitScale');
    const badgeText = isAnomaly ? I18n.t(unitScale.labelKey) : I18n.t('unitNormal');
    const problemLabel = I18n.t('problemLabel');
    const solutionLabel = I18n.t('solutionLabel');
    const problemText = I18n.t('issueUnitScaleDescProblem');
    const solutionText = I18n.t('issueUnitScaleDescSolution');
    const quickFixText = I18n.t('btnQuickScaleInch');

    el.innerHTML = `
      <div class="issue-header">
        <span class="issue-name">
          ${isAnomaly 
            ? '<svg width="14" height="14" viewBox="0 0 20 20" fill="#f59e0b"><path fill-rule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clip-rule="evenodd"></path></svg>'
            : '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"></path></svg>'
          }
          ${label}
        </span>
        <div class="issue-count-wrapper">
          <span class="issue-count" style="${isAnomaly ? 'color: #f59e0b;' : 'color: var(--status-success);'}">${badgeText}</span>
          <svg class="issue-chevron" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clip-rule="evenodd"/>
          </svg>
        </div>
      </div>
      <div class="issue-detail-drawer">
        <div class="issue-info-block ${isAnomaly ? 'problem' : ''}">
          <div class="issue-info-title">${problemLabel}</div>
          <div>${problemText}</div>
        </div>
        <div class="issue-info-block solution">
          <div class="issue-info-title">${solutionLabel}</div>
          <div>${solutionText}</div>
        </div>
        ${isAnomaly ? `
          <button type="button" class="btn btn-primary btn-mini btn-quick-fix" data-action="scale" data-factor="${unitScale.suggestedFactor}" data-reason="autoUnit" data-stop>
            ${quickFixText}
          </button>
        ` : ''}
      </div>
    `;

    // Click handler to expand/collapse
    if (!el.dataset.bound) {
      el.dataset.bound = 'true';
      el.addEventListener('click', (e) => {
        if (e.target.closest('.btn-quick-fix')) return;
        el.classList.toggle('expanded');
      });
    }
  }

  updateOverhangRow(overhangs, isOriginal = true) {
    const el = document.getElementById('issueOverhangs');
    if (!el) return;

    const isExpanded = el.classList.contains('expanded');
    const hasOverhangs = overhangs && overhangs.overhangAreaPercent > 0;
    el.className = `issue-item ${hasOverhangs ? 'warning' : 'success'} ${isExpanded ? 'expanded' : ''}`;

    const label = I18n.t('issueOverhangs');
    const badgeText = hasOverhangs 
      ? I18n.t('overhangBadge', { percent: overhangs.overhangAreaPercent, volume: overhangs.supportVolumeCm3 })
      : I18n.t('overhangNone');
    const problemLabel = I18n.t('problemLabel');
    const solutionLabel = I18n.t('solutionLabel');
    const problemText = I18n.t('issueOverhangsDescProblem', { 
      angle: overhangs?.thresholdDeg || 45, 
      volume: overhangs?.supportVolumeCm3 || 0 
    });
    const solutionText = I18n.t('issueOverhangsDescSolution');
    const quickFixText = I18n.t('btnShowOverhangsIn3D');

    el.innerHTML = `
      <div class="issue-header">
        <span class="issue-name">
          ${hasOverhangs 
            ? '<svg width="14" height="14" viewBox="0 0 20 20" fill="#f59e0b"><path fill-rule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clip-rule="evenodd"></path></svg>'
            : '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"></path></svg>'
          }
          ${label}
        </span>
        <div class="issue-count-wrapper">
          <span class="issue-count" style="${hasOverhangs ? 'color: #f59e0b;' : 'color: var(--status-success);'}">${badgeText}</span>
          <svg class="issue-chevron" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clip-rule="evenodd"/>
          </svg>
        </div>
      </div>
      <div class="issue-detail-drawer">
        <div class="issue-info-block ${hasOverhangs ? 'problem' : ''}">
          <div class="issue-info-title">${problemLabel}</div>
          <div>${problemText}</div>
        </div>
        <div class="issue-info-block solution">
          <div class="issue-info-title">${solutionLabel}</div>
          <div>${solutionText}</div>
        </div>
        ${hasOverhangs ? `
          <button type="button" class="btn btn-secondary btn-mini btn-quick-fix" data-action="overhang" data-stop>
            ${quickFixText}
          </button>
        ` : ''}
      </div>
    `;

    // Click handler to expand/collapse
    if (!el.dataset.bound) {
      el.dataset.bound = 'true';
      el.addEventListener('click', (e) => {
        if (e.target.closest('.btn-quick-fix')) return;
        el.classList.toggle('expanded');
      });
    }
  }

  updateOverhangMetricsUI(overhangs) {
    const badge = document.getElementById('currentOverhangBadge');
    const area = document.getElementById('overhangAreaMetric');
    const vol = document.getElementById('supportVolumeMetric');

    if (!overhangs) {
      if (badge) badge.textContent = '0%';
      if (area) area.textContent = '0 mm² (0%)';
      if (vol) vol.textContent = '0.0 cm³';
      return;
    }

    if (badge) badge.textContent = `${overhangs.overhangAreaPercent}%`;
    if (area) area.textContent = `${overhangs.overhangAreaMm2.toLocaleString()} mm² (${overhangs.overhangAreaPercent}%)`;
    if (vol) vol.textContent = `${overhangs.supportVolumeCm3.toLocaleString()} cm³`;
  }

  recalculateOverhangs(angleDeg = 45) {
    const geom = (this.currentMode === 'repaired' && this.repairedGeometry)
      ? this.repairedGeometry
      : this.originalGeometry;
    if (!geom) return;

    const totalArea = this.activeAnalysis ? this.activeAnalysis.surfaceAreaMm2 : 0;
    const overhangs = MeshAnalyzer.analyzeOverhangs(geom, { thresholdAngleDeg: angleDeg, overhangAngleDeg: angleDeg }, totalArea);

    if (this.activeAnalysis) {
      this.activeAnalysis.overhangs = overhangs;
    }

    if (this.viewer && overhangs.overhangTrianglesBuffer) {
      this.viewer.setOverhangHighlights(overhangs.overhangTrianglesBuffer, overhangs.overhangColorsBuffer);
    }

    // Update HUD and drawer limit labels
    const hudThreshold = document.getElementById('overhangHudThreshold');
    if (hudThreshold) hudThreshold.textContent = `Limit: ${angleDeg}°`;
    const legendThreshold = document.getElementById('overhangLegendThreshold');
    if (legendThreshold) legendThreshold.textContent = `Limit: ${angleDeg}°`;

    this.updateOverhangMetricsUI(overhangs);
    this.updateOverhangRow(overhangs, this.currentMode === 'original');
    this.updateMaterialMetrics();
  }

  toggleOverhangView(forceState) {
    const active = this.viewer.toggleOverhangs(forceState);
    const toggleOverhangViewportBtn = document.getElementById('toggleOverhangs');
    const toggleOverhangDrawerBtn = document.getElementById('btnToggleOverhangOverlay');
    const overhangHud = document.getElementById('viewerOverhangHud');
    if (toggleOverhangViewportBtn) toggleOverhangViewportBtn.classList.toggle('active', active);
    if (toggleOverhangDrawerBtn) toggleOverhangDrawerBtn.classList.toggle('active', active);
    if (overhangHud) overhangHud.style.display = active ? 'flex' : 'none';
  }

  switchSidebarTab(tabName) {
    if (tabName === 'shells') { this._shellsTabSeen = true; document.getElementById('shellsTabBadge')?.classList.remove('pulse'); }
    const tabs = { repair: ['tabBtnRepair', 'tabPaneRepair'], geometry: ['tabBtnGeometry', 'tabPaneGeometry'], shells: ['tabBtnShells', 'tabPaneShells'] };
    Object.entries(tabs).forEach(([name, [btnId, paneId]]) => {
      const active = name === tabName;
      const btn = document.getElementById(btnId);
      const pane = document.getElementById(paneId);
      btn?.classList.toggle('active', active);
      btn?.setAttribute('aria-selected', active ? 'true' : 'false');
      if (pane) {
        pane.classList.toggle('active', active);
        pane.style.display = active ? 'block' : 'none';
      }
    });
  }

  openOverhangDrawer() {
    this.switchSidebarTab('geometry');
    const toggleOverhangDrawer = document.getElementById('toggleOverhangDrawer');
    const overhangDrawerContent = document.getElementById('overhangDrawerContent');
    if (overhangDrawerContent && overhangDrawerContent.style.display !== 'flex') {
      overhangDrawerContent.style.display = 'flex';
      toggleOverhangDrawer?.classList.add('expanded');
      toggleOverhangDrawer?.setAttribute('aria-expanded', 'true');
    }
  }

  updateMaterialMetrics() {
    if (!this.activeAnalysis) return;
    const material = document.getElementById('materialSelect').value;
    const infill = parseInt(document.getElementById('infillSlider').value, 10);
    const an = this.activeAnalysis;
    // demo output: grid infill, 2 perimeters, 2 top and 2 bottom layers (perimeters follow the "Wandlinien" choice)
    const result = MeshAnalyzer.calculateMaterial(an.volumeCm3, material, infill, {
      surfaceAreaCm2: an.surfaceAreaCm2, flatAreaCm2: (an.flatAreaMm2 || 0) / 100,
      perimeters: parseInt(document.getElementById('checkPerimeters')?.value || '2', 10),
      nozzle: parseFloat(document.getElementById('checkNozzle')?.value || '0.4'), topBottom: 2, layer: 0.2,
    });

    document.getElementById('metricWeight').textContent = `${result.estimatedWeightGrams} g`;
    document.getElementById('metricFilament').textContent = `${result.filamentLengthMeters} m`;

    if (this.activeAnalysis.overhangs && this.activeAnalysis.overhangs.supportVolumeCm3 > 0) {
      const densities = { PLA: 1.24, PETG: 1.27, ABS: 1.04, TPU: 1.21, RESIN: 1.15 };
      const density = densities[material] || 1.24;
      const supportWeight = Math.round(this.activeAnalysis.overhangs.supportVolumeCm3 * density * 10) / 10;
      const volEl = document.getElementById('supportVolumeMetric');
      if (volEl) {
        volEl.textContent = `${this.activeAnalysis.overhangs.supportVolumeCm3.toLocaleString()} cm³ (~${supportWeight} g)`;
      }
    }
  }

  /**
   * Cancel ongoing repair immediately
   */
  cancelAutoRepair() {
    if (this.repairAbortController) {
      this.repairAbortController.abort('UserCancelled');
      this.repairAbortController = null;
    }
  }

  /**
   * Run automated mesh repair pipeline with animated feedback HUD, watchdog timeout, and cancellation
   */
  async runAutoRepair() {
    if (!this.originalGeometry) return;

    // Reset previous timeout notice box
    const timeoutBox = document.getElementById('timeoutNoticeBox');
    if (timeoutBox) timeoutBox.style.display = 'none';

    const btn = document.getElementById('btnAutoRepair');
    const btnCancel = document.getElementById('btnCancelAutoRepair');
    const overlay = document.getElementById('repairScanOverlay');
    const stepText = document.getElementById('scanStepText');
    const progressBar = document.getElementById('scanProgressBar');
    const percentText = document.getElementById('scanPercentText');
    const scanWatchdogSec = document.getElementById('scanWatchdogSec');
    const btnSpan = btn ? btn.querySelector('span') : null;

    // Calculate dynamic timeout based on geometry complexity
    const posAttr = this.originalGeometry.getAttribute('position');
    const triCount = posAttr ? Math.round(posAttr.count / 3) : 0;
    const timeoutSec = triCount > 1000000 ? 300 : (triCount > 100000 ? 120 : 60);
    const timeoutMs = timeoutSec * 1000;

    if (scanWatchdogSec) scanWatchdogSec.textContent = timeoutSec;

    const repairStart = Date.now();
    const faultsBefore = this.faultCount(this.activeAnalysis), trisBefore = triCount;

    // Create AbortController
    this.repairAbortController = new AbortController();
    const signal = this.repairAbortController.signal;

    // Set UI into active repair state
    const mobileBtn = document.getElementById('mobileBtnAutoRepair');
    const mobileSpan = document.getElementById('mobileBtnRepairText');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('running');
      if (btnSpan) btnSpan.textContent = I18n.t('repairBtnRunning');
    }
    if (mobileBtn) {
      mobileBtn.disabled = true;
      mobileBtn.classList.add('running');
      if (mobileSpan) mobileSpan.textContent = I18n.t('repairBtnRunning');
    }
    if (btnCancel) {
      btnCancel.style.display = 'inline-flex';
    }

    if (overlay) {
      overlay.classList.add('active');
    }

    try {
      if (stepText) stepText.textContent = I18n.t('repairStep1');
      if (progressBar) progressBar.style.width = '10%';
      if (percentText) percentText.textContent = '10%';

      const closeHoles = document.getElementById('optCloseHoles')?.checked ?? true;
      const fixNormals = document.getElementById('optFixNormals')?.checked ?? true;
      const weldTolerance = (document.getElementById('optWeldVerts')?.checked ?? true) ? 1e-4 : 0;
      const holeMode = document.getElementById('optHoleMode')?.value || 'auto';

      const sourceGeom = this.repairedGeometry || this.originalGeometry;
      const shouldFill = this.buildHoleFilter(sourceGeom);

      const onProgress = (stepKey, percent) => {
        if (progressBar) progressBar.style.width = `${percent}%`;
        if (percentText) percentText.textContent = `${percent}%`;
        const pass = /pass_(\d)/.exec(stepKey);
        const passTxt = pass ? ' ' + I18n.t('repairPass', { n: pass[1] }) : '';
        if (stepKey.includes('weld') && stepText) stepText.textContent = I18n.t('repairStep1') + passTxt;
        else if (stepKey.includes('holes') && stepText) stepText.textContent = I18n.t(stepKey === 'pass_3_holes' && percent > 60 ? 'repairStepClean' : 'repairStep2') + passTxt;
        else if (stepKey.includes('normals') && stepText) stepText.textContent = I18n.t('repairStep3');
        else if (stepKey.includes('finalize') && stepText) stepText.textContent = I18n.t('repairStep5');
      };

      const repaired = await MeshRepairer.autoRepairAsync(sourceGeom, { closeHoles, fixNormals, weldTolerance, holeMode, shouldFill, timeoutMs }, onProgress, signal);

      if (progressBar) progressBar.style.width = '100%';
      if (percentText) percentText.textContent = '100%';
      if (stepText) stepText.textContent = I18n.t('repairBtnDone');

      // Holes marked "Bohrung erhalten" were filled above; cut them back out so they stay as real bores
      const boreList = this.collectBores(sourceGeom);
      let finalGeom = repaired;
      let boreToast = null;
      if (boreList.length) {
        if (stepText) stepText.textContent = I18n.t('repairStep5');
        const carved = await this.carveBoresInto(repaired, boreList);
        finalGeom = carved.geometry || repaired;
        boreToast = carved.toast;
      }

      this.repairedGeometry = finalGeom;
      this.baseFullDetailGeometry = finalGeom.clone();
      this.hasAutoRepaired = true;
      this.updateDecimateSliderLabel?.();

      // Update 3D Viewport
      this.viewer.setRepairedGeometry(this.repairedGeometry);
      this.viewer.setShowPatches(document.getElementById('optShowPatches')?.checked ?? false);
      this.refreshHoleList?.();
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
        b.disabled = false;
        b.classList.toggle('active', b.dataset.mode === 'repaired');
      });

      // Analyze repaired mesh
      this.runAnalysis(this.repairedGeometry, false);

      if (btn) {
        btn.classList.remove('running');
        btn.classList.add('done');
        if (btnSpan) btnSpan.textContent = I18n.t('repairBtnDone');
      }
      if (mobileBtn) {
        mobileBtn.classList.remove('running');
        mobileBtn.classList.add('done');
        if (mobileSpan) mobileSpan.textContent = I18n.t('repairBtnDone');
      }
      const stickyBtnDone = document.getElementById('btnStickyAutoRepair');
      if (stickyBtnDone) {
        stickyBtnDone.disabled = true;
        stickyBtnDone.classList.add('done');
        const sp = stickyBtnDone.querySelector('span');
        if (sp) sp.textContent = I18n.t('repairBtnDone');
      }

      // Be honest about holes that could not be closed (non-manifold rim, excluded, failed)
      const stillOpen = (repaired.userData?.holeReport || []).filter((h) => h.status !== 'filled').length;
      if (stillOpen > 0) this.showToast(I18n.t('toastHolesOpen', { count: stillOpen }), 'warning');
      if (boreToast) this.showToast(boreToast.text, boreToast.type);
      else {
        // be honest when there was nothing to repair: same triangles, no errors in the source analysis
        const oa = sourceGeom === this.originalGeometry ? this.originalAnalysis : null;
        const wasClean = oa && ((oa.boundaryEdgesCount || 0) + (oa.nonManifoldEdgesCount || 0) + (oa.invertedEdgesCount || 0) + (oa.degenerateTriangles || 0)) === 0
          && (finalGeom.index ? finalGeom.index.count : finalGeom.getAttribute('position').count) === (sourceGeom.index ? sourceGeom.index.count : sourceGeom.getAttribute('position').count);
        const aft = this.activeAnalysis, fa = this.faultCount(aft);
        const holes = (repaired.userData?.holeReport || []).filter((h) => h.status === 'filled').length;
        this.showToast(wasClean ? I18n.t('toastRepairNothing') : I18n.t('toastRepairFacts', { s: Math.round((Date.now() - repairStart) / 1000), before: faultsBefore.toLocaleString(), after: fa.toLocaleString(), holes, t0: trisBefore.toLocaleString(), t1: aft.triangleCount.toLocaleString(), parts: aft.shellCount }), fa ? 'warning' : 'success');
      }
    } catch (err) {
      console.warn('Repair interrupted:', err);
      const isTimeout = err.name === 'TimeoutError' || String(err.message).startsWith('TIMEOUT');
      const isCancelled = err.name === 'AbortError' || err.message === 'USER_CANCELLED';

      if (isTimeout || isCancelled) {
        if (timeoutBox) {
          timeoutBox.style.display = 'block';
          const titleEl = document.getElementById('timeoutNoticeTitle');
          const descEl = document.getElementById('timeoutNoticeDesc');
          if (isCancelled) {
            if (titleEl) titleEl.textContent = I18n.t('toastRepairCancelled');
            if (descEl) descEl.textContent = I18n.t('timeoutAlertDesc');
          } else {
            if (titleEl) titleEl.textContent = I18n.t('timeoutAlertTitle');
            if (descEl) descEl.textContent = `${I18n.t('timeoutAlertDesc')} (${timeoutSec}s)`;
          }
        }

        this.showToast(isCancelled ? I18n.t('toastRepairCancelled') : I18n.t('toastRepairTimeout'), isCancelled ? 'info' : 'warning');
      } else {
        this.showToast(I18n.t('toastRepairFail', { error: err.message }), 'error');
      }

      // Revert to original view in viewer
      if (this.originalGeometry) {
        this.viewer.setOriginalGeometry(this.originalGeometry);
      }

      if (btn) {
        btn.classList.remove('running', 'done');
        btn.disabled = false;
        if (btnSpan) btnSpan.textContent = I18n.t('btnAutoRepair');
      }
      if (mobileBtn) {
        mobileBtn.classList.remove('running', 'done');
        mobileBtn.disabled = false;
        if (mobileSpan) mobileSpan.textContent = I18n.t('btnAutoRepair');
      }
    } finally {
      this.repairAbortController = null;
      if (btnCancel) btnCancel.style.display = 'none';
      if (overlay) {
        setTimeout(() => overlay.classList.remove('active'), 250);
      }
    }
  }

  /**
   * Drop active model flat onto build plate (lowest point Y=0)
   */
  runDropToBed() {
    const targetGeom = this.repairedGeometry || this.originalGeometry;
    if (!targetGeom) return;

    // Several loose parts: each part (the selected ones, or all) goes onto the bed on its own
    const ctx = this._shellCtx;
    if (ctx && ctx.analysis.shellCount > 1) {
      const picked = this.selectedShells && this.selectedShells.size ? this.selectedShells.size : ctx.analysis.shellCount;
      this.partOp((pos, nrm, vs, sel) => dropPartsToBed(pos, vs, sel), !(this.selectedShells && this.selectedShells.size));
      this.showToast(I18n.t('toastDroppedParts', { count: picked }), 'success');
      return;
    }

    const aligned = MeshRepairer.dropToBed(targetGeom);
    if (this.baseFullDetailGeometry) {
      this.baseFullDetailGeometry = MeshRepairer.dropToBed(this.baseFullDetailGeometry);
    }
    if (this.originalGeometry) {
      this.originalGeometry = MeshRepairer.dropToBed(this.originalGeometry);
    }
    if (this.repairedGeometry) {
      this.repairedGeometry = aligned;
      this.viewer.setRepairedGeometry(this.repairedGeometry);
    } else {
      this.viewer.setOriginalGeometry(this.originalGeometry);
    }

    this.runAnalysis(aligned, !this.repairedGeometry);
    this.showToast(I18n.t('toastDroppedBed'), 'success');
  }

  /**
   * Center active model horizontally on build plate (X=0, Z=0)
   */
  runCenterOnBed() {
    const targetGeom = this.repairedGeometry || this.originalGeometry;
    if (!targetGeom) return;

    const aligned = MeshRepairer.centerOnBed(targetGeom);
    if (this.baseFullDetailGeometry) {
      this.baseFullDetailGeometry = MeshRepairer.centerOnBed(this.baseFullDetailGeometry);
    }
    if (this.originalGeometry) {
      this.originalGeometry = MeshRepairer.centerOnBed(this.originalGeometry);
    }
    if (this.repairedGeometry) {
      this.repairedGeometry = aligned;
      this.viewer.setRepairedGeometry(this.repairedGeometry);
    } else {
      this.viewer.setOriginalGeometry(this.originalGeometry);
    }

    this.runAnalysis(aligned, !this.repairedGeometry);
    this.showToast(I18n.t('toastCenteredBed'), 'success');
  }

  /**
   * Rotate model 90 degrees around selected axis and drop to bed
   */
  runRotate(axis) {
    const targetGeom = this.repairedGeometry || this.originalGeometry;
    if (!targetGeom) return;

    const rotated = MeshRepairer.rotateGeometry(targetGeom, axis);
    if (this.baseFullDetailGeometry) {
      this.baseFullDetailGeometry = MeshRepairer.rotateGeometry(this.baseFullDetailGeometry, axis);
    }
    if (this.originalGeometry) {
      this.originalGeometry = MeshRepairer.rotateGeometry(this.originalGeometry, axis);
    }
    if (this.repairedGeometry) {
      this.repairedGeometry = rotated;
      this.viewer.setRepairedGeometry(this.repairedGeometry);
    } else {
      this.viewer.setOriginalGeometry(this.originalGeometry);
    }

    this.runAnalysis(rotated, !this.repairedGeometry);
    this.showToast(I18n.t('toastRotated', { axis: axis.toUpperCase() }), 'success');
  }

  /**
   * Scale model by factor (e.g. 25.4 for Inch to mm or 1/25.4 for mm to Inch)
   * @param {number} factor
   * @param {string} mode
   */
  applyScale(factor, mode = 'inchToMm') {
    const targetGeom = this.repairedGeometry || this.originalGeometry;
    if (!targetGeom) return;

    this.currentScaleFactor = (this.currentScaleFactor || 1.0) * factor;

    if (this.baseFullDetailGeometry) {
      this.baseFullDetailGeometry = MeshRepairer.scaleGeometry(this.baseFullDetailGeometry, factor);
    }
    if (this.originalGeometry) {
      this.originalGeometry = MeshRepairer.scaleGeometry(this.originalGeometry, factor);
    }
    if (this.repairedGeometry) {
      this.repairedGeometry = MeshRepairer.scaleGeometry(this.repairedGeometry, factor);
      this.viewer.setRepairedGeometry(this.repairedGeometry);
    } else {
      this.viewer.setOriginalGeometry(this.originalGeometry);
    }

    const activeMesh = this.repairedGeometry ? this.viewer.repairedMesh : this.viewer.originalMesh;
    if (activeMesh && this.viewer.fitCameraToMesh) {
      this.viewer.fitCameraToMesh(activeMesh);
    }

    const currentGeom = this.repairedGeometry || this.originalGeometry;
    this.runAnalysis(currentGeom, !this.repairedGeometry);
    this.updateScaleUI();

    const toastMsg = factor > 1 ? I18n.t('toastScaledInchToMm') : I18n.t('toastScaledMmToInch');
    this.showToast(toastMsg, 'success');
  }

  /**
   * Reset model to 100% original unscaled geometry
   */
  resetScale() {
    if (!this.rawLoadedGeometry) return;
    this.currentScaleFactor = 1.0;

    this.originalGeometry = MeshRepairer.alignToBed(this.rawLoadedGeometry.clone());
    this.baseFullDetailGeometry = this.originalGeometry.clone();
    this.repairedGeometry = null;
    this.hasAutoRepaired = false;

    document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
    document.querySelector('.mode-btn[data-mode="original"]')?.classList.add('active');

    this.viewer.setOriginalGeometry(this.originalGeometry);
    if (this.viewer.originalMesh && this.viewer.fitCameraToMesh) {
      this.viewer.fitCameraToMesh(this.viewer.originalMesh);
    }

    this.runAnalysis(this.originalGeometry, true);
    this.updateScaleUI();
    this.showToast(I18n.t('toastScaleReset'), 'info');
  }

  updateScaleUI() {
    const factor = this.currentScaleFactor || 1.0;
    const badge = document.getElementById('currentScaleBadge');
    if (badge) {
      badge.textContent = `${factor.toFixed(2)}×`;
      if (Math.abs(factor - 1.0) > 0.001) {
        badge.style.color = 'var(--accent-cyan)';
        badge.style.borderColor = 'var(--accent-cyan)';
      } else {
        badge.style.color = 'var(--text-muted)';
        badge.style.borderColor = 'var(--border-subtle)';
      }
    }
    const btnResetScale = document.getElementById('btnResetScale');
    if (btnResetScale) {
      btnResetScale.disabled = Math.abs(factor - 1.0) <= 0.001;
    }
  }

  /**
   * Run mesh decimation / polygon reduction
   */
  async runDecimation() {
    const sourceGeom = this.baseFullDetailGeometry || this.originalGeometry;
    if (!sourceGeom) return;

    const btn = document.getElementById('btnDecimate');
    const rawVal = parseFloat(document.getElementById('decimateRatio').value);
    const ratio = rawVal > 1 ? rawVal / 100 : rawVal;
    
    if (btn) {
      btn.disabled = true;
      btn.textContent = I18n.currentLang === 'de' ? 'Reduziere Polygone...' : 'Reducing Polygons...';
    }

    this.showToast(I18n.t('toastDecimating', { ratio: Math.round(ratio * 100) }), 'info');

    // Allow UI to render toast & spinner
    await new Promise((r) => setTimeout(r, 60));

    try {
      const sourceTris = sourceGeom.index ? sourceGeom.index.count / 3 : sourceGeom.getAttribute('position').count / 3;
      const decimated = MeshRepairer.decimate(sourceGeom, ratio);

      // decimate() sets _decimateFailed=true when the mesh is too low-poly for grid clustering
      if (decimated._decimateFailed) {
        throw new Error(I18n.currentLang === 'de'
          ? 'Das Mesh hat zu wenige Dreiecke für eine Polygon-Dezimierung.'
          : 'The mesh has too few triangles for polygon decimation.');
      }

      this.repairedGeometry = decimated;

      // Update 3D Viewport
      this.viewer.setRepairedGeometry(this.repairedGeometry);
      
      // Update UI mode switch
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
        b.disabled = false;
        b.classList.remove('active');
      });
      document.querySelectorAll('.mode-btn[data-mode="repaired"], .mode-quick-btn[data-mode="repaired"]').forEach((b) => b.classList.add('active'));
      const btnResetDecimate = document.getElementById('btnResetDecimate');
      if (btnResetDecimate) btnResetDecimate.disabled = false;

      // Re-run diagnostics to update triangle and vertex metrics immediately
      this.runAnalysis(this.repairedGeometry, false);

      { const t1 = this.activeAnalysis.triangleCount, t0 = sourceTris; this.showToast(I18n.t('toastDecimateFacts', { t0: Math.round(t0).toLocaleString(), t1: t1.toLocaleString(), pct: t0 ? Math.round((1 - t1 / t0) * 100) : 0 }), 'success'); }
    } catch (err) {
      console.error('Decimation error:', err);
      this.showToast(I18n.t('toastDecimateFail', { error: err.message }), 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = I18n.t('btnDecimate');
      }
    }
  }

  /**
   * Reset decimation back to the un-decimated base geometry and reset slider to default 50%
   */
  resetDecimation() {
    const slider = document.getElementById('decimateRatio');
    const input = document.getElementById('decimateInput');
    if (slider) {
      slider.value = '50';
      slider.dispatchEvent(new Event('input'));
    }
    if (input) {
      input.value = '50';
    }
    if (typeof this.updateDecimateSliderLabel === 'function') {
      this.updateDecimateSliderLabel();
    }
    const btnResetDecimate = document.getElementById('btnResetDecimate');
    if (btnResetDecimate) btnResetDecimate.disabled = true;

    const base = this.baseFullDetailGeometry || this.originalGeometry;
    if (!base) return;

    if (this.hasAutoRepaired) {
      this.repairedGeometry = base.clone();
      this.viewer.setRepairedGeometry(this.repairedGeometry, false);
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.mode-btn[data-mode="repaired"], .mode-quick-btn[data-mode="repaired"]').forEach((b) => b.classList.add('active'));
      this.runAnalysis(this.repairedGeometry, false);
    } else {
      this.repairedGeometry = null;
      if (this.viewer.repairedMesh) {
        this.viewer.scene.remove(this.viewer.repairedMesh);
        this.viewer.repairedMesh.geometry.dispose();
        this.viewer.repairedMesh = null;
      }
      this.viewer.switchViewMode('original');
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
        b.classList.remove('active');
        if (b.dataset.mode !== 'original') {
          b.disabled = true;
        } else {
          b.disabled = false;
          b.classList.add('active');
        }
      });
      this.runAnalysis(this.originalGeometry, true);
    }

    this.showToast(I18n.t('toastDecimateReset'), 'info');
  }

  /**
   * Run volume-preserving surface smoothing (Taubin) with structure feasibility check
   * Always computes non-destructively from base un-smoothed geometry so levels can be changed freely anytime.
   */
  async runSmoothing() {
    const sourceGeom = this.baseFullDetailGeometry || this.originalGeometry;
    if (!sourceGeom) return;

    const alertEl = document.getElementById('smoothFeasibilityAlert');
    const alertText = document.getElementById('smoothFeasibilityText');
    const btn = document.getElementById('btnSmoothMesh');

    // Structural feasibility pre-check (smoothing bad non-manifold meshes leads to collapse)
    const currentAnalysis = this.activeAnalysis || MeshAnalyzer.analyze(sourceGeom);
    const hasCriticalIssues = (currentAnalysis.nonManifoldEdgesCount > 0 || currentAnalysis.boundaryEdgesCount > 0);

    if (hasCriticalIssues && !this.hasAutoRepaired) {
      if (alertEl) {
        alertEl.style.display = 'block';
        if (alertText) {
          alertText.textContent = I18n.t('smoothFeasibilityWarning');
        }
      }
    } else {
      if (alertEl) alertEl.style.display = 'none';
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = I18n.t('btnSmoothingRunning');
    }

    this.showToast(I18n.t('toastSmoothing'), 'info');
    this.beginLoading({ title: I18n.t('loadingSmoothTitle'), desc: I18n.t('loadingSmoothStage_prep'), pct: 0 });
    await this.nextPaint();
    const onSmoothProgress = (pct, stage, n, total) => {
      const desc = I18n.t('loadingSmoothStage_' + stage, { n, total });
      this.updateLoading({ pct, desc });
      if (btn) btn.textContent = I18n.t('btnSmoothingRunning').replace(/\.*$/, '') + ' ' + pct + ' %';
    };

    try {
      // Bug 4 fix: All 4 intensity levels get distinct iteration counts
      const intensityVal = parseInt(document.getElementById('smoothIntensity').value, 10);
      const iterations = intensityVal === 1 ? 4 : intensityVal === 2 ? 8 : intensityVal === 3 ? 14 : 20;
      const preserveSharpEdges = intensityVal <= 2;
      // Subdivision passes: each pass 4× the polygon count and curves edges to the true surface.
      // More passes = genuinely round geometry in slicer (not just smooth shading).
      // Intensity 1: no subdivision (fast, only smooths existing vertices)
      // Intensity 2: 1 pass (48→192 triangles for 24-seg cylinder)
      // Intensity 3: 2 passes (24→96→384 segments for cylinder)
      // Intensity 4: 3 passes (24→96→384→1536 segments for cylinder)
      const subdivide = intensityVal >= 2;
      const subdivisionPasses = intensityVal === 2 ? 1 : intensityVal === 3 ? 2 : intensityVal === 4 ? 3 : 0;

      const smoothFn = MeshRepairer.smoothMesh || MeshRepairer.smoothTaubin;
      // Bug 3 fix: await the async smoothing call so the UI thread stays responsive
      const smoothed = await smoothFn.call(MeshRepairer, sourceGeom, {
        iterations,
        preserveSharpEdges,
        angleThresholdDeg: 35,
        subdivide,
        subdivisionPasses,
        onProgress: onSmoothProgress
      });

      this.repairedGeometry = smoothed;

      // Update Viewport & UI with smooth shading
      this.viewer.setRepairedGeometry(this.repairedGeometry, true);
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
        b.disabled = false;
        b.classList.remove('active');
      });
      document.querySelectorAll('.mode-btn[data-mode="repaired"], .mode-quick-btn[data-mode="repaired"]').forEach((b) => b.classList.add('active'));

      // Re-run diagnostics
      this.runAnalysis(this.repairedGeometry, false);

      this.showToast(I18n.t('toastSmoothFacts', { n: iterations, t: this.activeAnalysis.triangleCount.toLocaleString() }), 'success');
    } catch (err) {
      console.error('Smoothing error:', err);
      this.showToast(I18n.t('toastRepairFail', { error: err.message }), 'error');
    } finally {
      await this.endLoading(200);
      if (btn) {
        btn.disabled = false;
        btn.textContent = I18n.t('btnSmoothMesh');
      }
      // Always re-enable reset button so user can revert to base geometry.
      // Previously only in try-block → any error left reset permanently disabled.
      const btnResetSmooth = document.getElementById('btnResetSmooth');
      if (btnResetSmooth) btnResetSmooth.disabled = !this.baseFullDetailGeometry && !this.originalGeometry;
    }
  }

  /**
   * Reset smoothing back to the un-smoothed base geometry and reset intensity slider to default (Medium)
   */
  resetSmoothing() {
    const smoothSlider = document.getElementById('smoothIntensity');
    if (smoothSlider) {
      smoothSlider.value = '2';
      smoothSlider.dispatchEvent(new Event('input'));
    }
    const smoothVal = document.getElementById('smoothIntensityValue');
    if (smoothVal) smoothVal.textContent = I18n.t('levelMedium');
    const btnResetSmooth = document.getElementById('btnResetSmooth');
    if (btnResetSmooth) btnResetSmooth.disabled = true;

    const base = this.baseFullDetailGeometry || this.originalGeometry;
    if (!base) return;

    if (this.hasAutoRepaired) {
      this.repairedGeometry = base.clone();
      this.viewer.setRepairedGeometry(this.repairedGeometry, false);
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.mode-btn[data-mode="repaired"], .mode-quick-btn[data-mode="repaired"]').forEach((b) => b.classList.add('active'));
      this.runAnalysis(this.repairedGeometry, false);
    } else {
      this.repairedGeometry = null;
      if (this.viewer.repairedMesh) {
        this.viewer.scene.remove(this.viewer.repairedMesh);
        this.viewer.repairedMesh.geometry.dispose();
        this.viewer.repairedMesh = null;
      }
      this.viewer.switchViewMode('original');
      document.querySelectorAll('.mode-btn, .mode-quick-btn').forEach((b) => {
        b.classList.remove('active');
        if (b.dataset.mode !== 'original') {
          b.disabled = true;
        } else {
          b.disabled = false;
          b.classList.add('active');
        }
      });
      this.runAnalysis(this.originalGeometry, true);
    }

    this.showToast(I18n.t('toastSmoothReset'), 'info');
  }

  /**
   * Export active geometry to file format
   */
  async exportModel(format) {
    const targetGeom = this.repairedGeometry || this.originalGeometry;
    if (!targetGeom) {
      this.showToast(I18n.t('toastNoModelExport'), 'error');
      return;
    }

    const baseName = `${this.currentFileRawName}_repaired`;

    // Internal space is Y-up. STL/3MF consumers (all slicers) expect Z-up, so rotate back on export.
    // OBJ stays Y-up (matches how OBJ files are imported).
    let exportGeom = targetGeom;
    if (format !== 'obj') {
      exportGeom = targetGeom.clone();
      exportGeom.rotateX(Math.PI / 2);
    }

    try {
      switch (format) {
        case 'stl-binary': {
          const buffer = MeshExporter.toBinarySTL(exportGeom);
          MeshExporter.downloadFile(buffer, `${baseName}.stl`, 'application/octet-stream');
          this.showToast(I18n.t('toastDownloadedBinary'), 'success');
          break;
        }
        case 'stl-ascii': {
          const blob = MeshExporter.toAsciiSTL(exportGeom, baseName);
          MeshExporter.downloadFile(blob, `${baseName}_ascii.stl`, 'text/plain');
          this.showToast(I18n.t('toastDownloadedAscii'), 'success');
          break;
        }
        case '3mf': {
          const blob = await MeshExporter.to3MF(exportGeom);
          MeshExporter.downloadFile(blob, `${baseName}.3mf`, 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml');
          this.showToast(I18n.t('toastDownloaded3MF'), 'success');
          break;
        }
        case 'obj': {
          const blob = MeshExporter.toOBJ(exportGeom);
          MeshExporter.downloadFile(blob, `${baseName}.obj`, 'text/plain');
          this.showToast(I18n.t('toastDownloadedOBJ'), 'success');
          break;
        }
      }
    } catch (err) {
      console.error(err);
      this.showToast(err.message || String(err), 'error');
    } finally {
      if (exportGeom !== targetGeom) exportGeom.dispose();
    }
  }

  /**
   * Direct OBJ parser for client-side zero-upload with robust vertex/face handling
   */
  parseOBJText(text) {
    const lines = text.split(/\r?\n/);
    const positions = [];
    const faces = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.charCodeAt(0) === 35 /* # */) continue;

      if (line.charCodeAt(0) === 118 && (line.charCodeAt(1) === 32 || line.charCodeAt(1) === 9)) {
        const parts = line.split(/\s+/).slice(1);
        if (parts.length >= 3) {
          const x = parseFloat(parts[0]), y = parseFloat(parts[1]), z = parseFloat(parts[2]);
          // Keep vertex numbering intact even if a coordinate is broken
          positions.push(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0);
        }
      } else if (line.charCodeAt(0) === 102 && (line.charCodeAt(1) === 32 || line.charCodeAt(1) === 9)) {
        const vertexTotal = positions.length / 3;
        const parts = line.split(/\s+/).slice(1).filter(Boolean);
        const vIndices = parts.map((p) => {
          const v = parseInt(p.split('/')[0], 10);
          if (!Number.isFinite(v) || v === 0) return NaN;
          return v > 0 ? v - 1 : vertexTotal + v;
        });
        if (vIndices.some((v) => Number.isNaN(v))) continue;

        // Fan triangulation for quads / n-gons
        for (let j = 1; j < vIndices.length - 1; j++) {
          faces.push(vIndices[0], vIndices[j], vIndices[j + 1]);
        }
      }
    }

    if (positions.length === 0) {
      throw new Error(I18n.t('toastNoGeometry'));
    }

    // Drop faces that reference non-existing vertices
    const vertexTotal = positions.length / 3;
    const cleanFaces = [];
    for (let i = 0; i < faces.length; i += 3) {
      const a = faces[i], b = faces[i + 1], c = faces[i + 2];
      if (a >= 0 && b >= 0 && c >= 0 && a < vertexTotal && b < vertexTotal && c < vertexTotal) {
        cleanFaces.push(a, b, c);
      }
    }

    if (cleanFaces.length === 0) throw new Error(I18n.t('errNoTriangles'));

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(cleanFaces);
    geom.computeVertexNormals();
    const droppedFaces = (faces.length - cleanFaces.length) / 3;
    geom.userData.loadWarnings = droppedFaces > 0 ? [['warnBadFaces', { n: this.fmtCount(droppedFaces) }]] : [];
    return geom;
  }

  /**
   * 3MF parser: reads the build list, component trees, item/component transforms, the model unit
   * and external model parts (Bambu Studio / OrcaSlicer store meshes in 3D/Objects/*.model).
   */
  async parse3MFBuffer(buffer) {
    const JSZip = await loadJSZip();
    let zip;
    try { zip = await JSZip.loadAsync(buffer); } catch (e) { throw new Error(I18n.t('err3mfNotZip')); }
    const names = Object.keys(zip.files);
    const lower = (s) => s.toLowerCase();
    const modelFiles = names.filter((k) => lower(k).endsWith('.model') && !zip.files[k].dir);
    if (modelFiles.length === 0) {
      throw new Error(I18n.t('err3mfNoModel'));
    }

    const parser = new DOMParser();
    const byLocal = (parent, tag) => Array.from(parent.getElementsByTagNameNS('*', tag));
    const childrenByLocal = (parent, tag) => Array.from(parent.children).filter((c) => c.localName === tag);
    const UNIT_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

    // Parse every model part: path -> { unit, objects: Map(id -> {mesh|components}) , build }
    const parts = new Map();
    let badXml = false;
    for (const path of modelFiles) {
      let xml = (await zip.file(path).async('text')).replace(/^[\s\uFEFF]+/, '');
      // Fast path: meshes are read as text (regex scan -> typed arrays) and removed from the XML before the DOM parser sees it.
      // A DOM element per vertex/triangle is very slow and memory-hungry for large files (1M+ triangles).
      const fastMeshes = [];
      if (xml.length > 200000) {
        const rV = /<vertex\b[^>]*?\bx="([^"]*)"[^>]*?\by="([^"]*)"[^>]*?\bz="([^"]*)"/g;
        const rT = /<triangle\b[^>]*?\bv1="(\d+)"[^>]*?\bv2="(\d+)"[^>]*?\bv3="(\d+)"/g;
        let out = '', at = 0, ok = true;
        for (;;) {
          const m0 = xml.indexOf('<mesh>', at); if (m0 < 0) break;
          const m1 = xml.indexOf('</mesh>', m0); if (m1 < 0) { ok = false; break; }
          const body = xml.slice(m0, m1);
          const nvTag = body.split('<vertex ').length - 1, ntTag = body.split('<triangle ').length - 1;
          const pos = new Float32Array(nvTag * 3); let nv = 0, m;
          rV.lastIndex = 0;
          while ((m = rV.exec(body))) { pos[nv * 3] = +m[1] || 0; pos[nv * 3 + 1] = +m[2] || 0; pos[nv * 3 + 2] = +m[3] || 0; nv++; }
          const idxAll = new Uint32Array(ntTag * 3); let ni = 0, nt = 0;
          rT.lastIndex = 0;
          while ((m = rT.exec(body))) { const a = +m[1], b = +m[2], c = +m[3]; nt++; if (a < nv && b < nv && c < nv) { idxAll[ni++] = a; idxAll[ni++] = b; idxAll[ni++] = c; } }
          if (nv !== nvTag || nt !== ntTag) { ok = false; break; } // unusual attribute layout: use the DOM path for this file
          fastMeshes.push({ pos, idx: ni === idxAll.length ? idxAll : idxAll.subarray(0, ni) });
          out += xml.slice(at, m0) + '<mesh data-fast="' + (fastMeshes.length - 1) + '"/>';
          at = m1 + 7;
        }
        if (ok && fastMeshes.length) xml = out + xml.slice(at); else fastMeshes.length = 0;
      }
      const doc = parser.parseFromString(xml, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) { badXml = true; continue; }
      const root = doc.documentElement;
      const unit = UNIT_MM[(root.getAttribute('unit') || 'millimeter').toLowerCase()] ?? 1;
      const objects = new Map();
      const resources = childrenByLocal(root, 'resources')[0];
      if (resources) {
        for (const obj of childrenByLocal(resources, 'object')) {
          const id = obj.getAttribute('id');
          const entry = { mesh: null, components: [], name: obj.getAttribute('name') || '' };
          const meshEl = childrenByLocal(obj, 'mesh')[0];
          if (meshEl && meshEl.hasAttribute('data-fast')) {
            entry.mesh = fastMeshes[+meshEl.getAttribute('data-fast')];
          } else if (meshEl) {
            const vEl = childrenByLocal(meshEl, 'vertices')[0];
            const tEl = childrenByLocal(meshEl, 'triangles')[0];
            // live HTMLCollections + typed arrays: no Array.from copies and no growing JS arrays (large 3MF files have millions of elements)
            const verts = vEl ? vEl.children : [];
            const tris = tEl ? tEl.children : [];
            const nv = verts.length, nt = tris.length;
            const pos = new Float32Array(nv * 3);
            for (let i = 0; i < nv; i++) {
              const e = verts[i];
              pos[i * 3] = +e.getAttribute('x') || 0;
              pos[i * 3 + 1] = +e.getAttribute('y') || 0;
              pos[i * 3 + 2] = +e.getAttribute('z') || 0;
            }
            const idxAll = new Uint32Array(nt * 3);
            let ni = 0;
            for (let i = 0; i < nt; i++) {
              const e = tris[i];
              const a = +e.getAttribute('v1'), b = +e.getAttribute('v2'), c = +e.getAttribute('v3');
              if (a >= 0 && b >= 0 && c >= 0 && a < nv && b < nv && c < nv) { idxAll[ni++] = a; idxAll[ni++] = b; idxAll[ni++] = c; }
            }
            const idx = ni === idxAll.length ? idxAll : idxAll.subarray(0, ni);
            entry.mesh = { pos, idx };
          }
          const compsEl = childrenByLocal(obj, 'components')[0];
          if (compsEl) {
            for (const c of childrenByLocal(compsEl, 'component')) {
              entry.components.push({
                objectid: c.getAttribute('objectid'),
                path: c.getAttribute('p:path') || c.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'path') || null,
                transform: c.getAttribute('transform')
              });
            }
          }
          objects.set(id, entry);
        }
      }
      const items = [];
      const buildEl = childrenByLocal(root, 'build')[0];
      if (buildEl) {
        for (const it of childrenByLocal(buildEl, 'item')) {
          items.push({ objectid: it.getAttribute('objectid'), transform: it.getAttribute('transform') });
        }
      }
      parts.set(path, { unit, objects, items });
    }
    if (parts.size === 0) {
      throw new Error(I18n.t(badXml ? 'err3mfXml' : 'err3mfNoModel'));
    }

    // Slicer metadata (Bambu Studio / OrcaSlicer / Anycubic Slicer Next): object names and which plate every object sits on.
    // Only read for the object list; the geometry path below does not depend on it.
    const cfgNames = new Map(), cfgPlate = new Map();
    try {
      const cfgKey = names.find((k) => lower(k) === 'metadata/model_settings.config');
      if (cfgKey) {
        const cd = parser.parseFromString(await zip.file(cfgKey).async('text'), 'application/xml');
        for (const o of Array.from(cd.getElementsByTagName('object'))) {
          for (const m of childrenByLocal(o, 'metadata')) if (m.getAttribute('key') === 'name') { cfgNames.set(o.getAttribute('id'), m.getAttribute('value')); break; }
        }
        for (const pl of Array.from(cd.getElementsByTagName('plate'))) {
          let pid = null;
          for (const m of childrenByLocal(pl, 'metadata')) if (m.getAttribute('key') === 'plater_id') pid = +m.getAttribute('value');
          for (const mi of childrenByLocal(pl, 'model_instance')) for (const m of childrenByLocal(mi, 'metadata')) if (m.getAttribute('key') === 'object_id') cfgPlate.set(m.getAttribute('value'), pid);
        }
      }
    } catch (e) { /* metadata is optional */ }
    // A MeshDoc project: the cuts and settings of an earlier session travel in Metadata/meshdoc.json
    this._pendingProject = null;
    try {
      const pk = names.find((k) => lower(k) === 'metadata/meshdoc.json');
      if (pk) { const pj = JSON.parse(await zip.file(pk).async('text')); if (pj && pj.meshdoc && pj.version >= 1) this._pendingProject = pj; }
    } catch (e) { this._pendingProject = null; }

    // Main model = the one with a build list (prefer the standard path)
    let mainPath = Array.from(parts.keys()).find((p) => lower(p) === '3d/3dmodel.model' && parts.get(p).items.length);
    if (!mainPath) mainPath = Array.from(parts.keys()).find((p) => parts.get(p).items.length);

    const posChunks = [], idxChunks = [];
    let posLen = 0, idxLen = 0;
    const normalizePath = (p) => (p || '').replace(/^\/+/, '');
    const findPart = (p) => {
      const want = lower(normalizePath(p));
      return Array.from(parts.keys()).find((k) => lower(k) === want);
    };

    // 3MF matrix: 12 numbers "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (row vectors)
    const parseMatrix = (str) => {
      const m = new THREE.Matrix4();
      if (!str) return m;
      const n = str.trim().split(/\s+/).map(Number);
      if (n.length !== 12 || n.some((v) => !Number.isFinite(v))) return m;
      m.set(
        n[0], n[3], n[6], n[9],
        n[1], n[4], n[7], n[10],
        n[2], n[5], n[8], n[11],
        0, 0, 0, 1
      );
      return m;
    };

    const emitMesh = (mesh, matrix, unitScale) => {
      const base = posLen / 3;
      const full = new THREE.Matrix4().makeScale(unitScale, unitScale, unitScale).multiply(matrix.clone());
      const e = full.elements; // column-major
      const src = mesh.pos, np = src.length;
      const out = new Float32Array(np);
      for (let i = 0; i < np; i += 3) {
        const x = src[i], y = src[i + 1], z = src[i + 2];
        out[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
        out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      }
      const flip = full.determinant() < 0; // mirrored transform -> keep winding outward
      const ni = mesh.idx.length, oi = new Uint32Array(ni);
      for (let i = 0; i < ni; i += 3) {
        oi[i] = base + mesh.idx[i];
        oi[i + 1] = base + mesh.idx[flip ? i + 2 : i + 1];
        oi[i + 2] = base + mesh.idx[flip ? i + 1 : i + 2];
      }
      posChunks.push(out); idxChunks.push(oi); posLen += np; idxLen += ni;
    };

    const visit = (partPath, objectId, matrix, depth) => {
      if (depth > 16) return;
      const part = parts.get(partPath);
      const obj = part && part.objects.get(objectId);
      if (!obj) return;
      if (obj.mesh && obj.mesh.idx.length) emitMesh(obj.mesh, matrix, part.unit);
      for (const c of obj.components) {
        const targetPath = c.path ? (findPart(c.path) || partPath) : partPath;
        const m = matrix.clone().multiply(parseMatrix(c.transform));
        visit(targetPath, c.objectid, m, depth + 1);
      }
    };

    let sourceObjects = 0;
    const objectList = [];   // per build item: name, plate and the range of its vertices/indices in the merged mesh
    if (mainPath && parts.get(mainPath).items.length) {
      sourceObjects = parts.get(mainPath).items.length;
      let itemNo = 0;
      for (const item of parts.get(mainPath).items) {
        const r0 = { p: posLen, i: idxLen };
        visit(mainPath, item.objectid, parseMatrix(item.transform), 0);
        itemNo++;
        if (posLen > r0.p) {
          const top = parts.get(mainPath).objects.get(item.objectid);
          objectList.push({ name: cfgNames.get(item.objectid) || (top && top.name) || '', plate: cfgPlate.get(item.objectid) ?? null, p0: r0.p, p1: posLen, i0: r0.i, i1: idxLen, no: itemNo });
        }
      }
    } else {
      // No build list: take every mesh object we can find
      for (const [path, part] of parts) {
        for (const [id] of part.objects) visit(path, id, new THREE.Matrix4(), 0);
      }
    }

    // a MeshDoc project with cut parts: the parts are only for the slicer, the work continues on the uncut model stored next to them
    if (this._pendingProject && this._pendingProject.base) {
      try {
        const bk = names.find((k) => lower(k) === lower(this._pendingProject.base));
        const buf = bk ? await zip.file(bk).async('arraybuffer') : null;
        if (buf && buf.byteLength > 8) {
          const dv = new DataView(buf), np = dv.getUint32(0, true), ni = dv.getUint32(4, true);
          if (buf.byteLength === 8 + 4 * np + 4 * ni) {
            posChunks.length = 0; idxChunks.length = 0;
            posChunks.push(new Float32Array(buf.slice(8, 8 + 4 * np))); idxChunks.push(new Uint32Array(buf.slice(8 + 4 * np)));
            posLen = np; idxLen = ni; objectList.length = 0; sourceObjects = 1;
          }
        }
      } catch (e) { /* fall back to the parts */ }
    }
    if (posLen === 0 || idxLen === 0) {
      throw new Error(I18n.t('err3mfNoModel'));
    }

    const positions = new Float32Array(posLen), indices = new Uint32Array(idxLen);
    let po = 0, io = 0;
    for (const c of posChunks) { positions.set(c, po); po += c.length; }
    for (const c of idxChunks) { indices.set(c, io); io += c.length; }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeVertexNormals();
    geom.userData.sourceObjects = sourceObjects;
    this._pending3mfObjects = objectList.length > 1 ? { list: objectList } : null;
    return geom;
  }

  /**
   * Load built-in sample models
   */
  loadSampleModel(type) {
    let geom;
    if (type === 'brokenCube') {
      const box = new THREE.BoxGeometry(40, 40, 40);
      const indices = Array.from(box.index.array);
      const brokenIndices = indices.slice(0, indices.length - 6);
      geom = box.clone();
      geom.setIndex(brokenIndices);
      this.currentFileName = 'sample_broken_box_with_hole.stl';
      this.currentFileRawName = 'sample_broken_box';
    } else if (type === 'torus') {
      geom = new THREE.TorusGeometry(25, 10, 24, 48);
      this.currentFileName = 'sample_watertight_torus.stl';
      this.currentFileRawName = 'sample_torus';
    } else if (type === 'overlap') {
      // Three closed solids that overlap each other: shows the "Getrennte Teile" row and the boolean union
      const parts = [
        new THREE.BoxGeometry(30, 30, 30).translate(-10, 0, 0),
        new THREE.BoxGeometry(30, 30, 30).translate(10, 6, 3),
        new THREE.SphereGeometry(14, 32, 20).translate(0, 17, 0)
      ].map((g) => g.toNonIndexed());
      const total = parts.reduce((n, g) => n + g.getAttribute('position').count, 0);
      const arr = new Float32Array(total * 3);
      let off = 0;
      parts.forEach((g) => { arr.set(g.getAttribute('position').array, off); off += g.getAttribute('position').array.length; });
      geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      this.currentFileName = 'sample_overlapping_parts.stl';
      this.currentFileRawName = 'sample_overlap';
    } else if (type === 'splitCube') {
      geom = new THREE.BoxGeometry(41, 41, 41).toNonIndexed();
      this.currentFileName = 'sample_cube_41.stl';
      this.currentFileRawName = 'sample_cube_41';
    } else if (type === 'splitBoat') {
      this.loadSplitBoat();
      return;
    } else if (type === 'splitCorner') {
      this.loadSplitCorner();
      return;
    } else if (type === 'cylinder') {
      geom = new THREE.CylinderGeometry(20, 20, 40, 24, 1, true);
      this.currentFileName = 'sample_open_cylinder.stl';
      this.currentFileRawName = 'sample_cylinder';
    }

    geom.computeVertexNormals();
    this.lastSourceObjects = 0;
    this.setOriginalModel(geom, 0);
    window.dispatchEvent(new CustomEvent('meshdoc:model-loaded'));
  }

  /** Demo for the split mode: hull, cabin with a window hole, roof and a chimney, unioned into one watertight solid (Y-up, mm). */
  async loadSplitBoat() {
    const { loadManifold } = await import('./csg.js?v=2.0.0');
    const W = await loadManifold();
    const { Manifold } = W;
    const box = (sx, sy, sz, x, y, z) => Manifold.cube([sx, sy, sz], false).translate([x - sx / 2, y, z - sz / 2]);
    let m = box(30, 12, 64, 0, 0, 0).add(box(20, 18, 22, 0, 12, -5)).add(box(24, 2, 26, 0, 30, -5))
      .add(Manifold.cylinder(14, 4.5, 4.5, 40, false).rotate([-90, 0, 0]).translate([0, 32, -5]));
    m = m.subtract(Manifold.cylinder(30, 3, 3, 32, true).rotate([0, 90, 0]).translate([0, 21, -5]));
    const mesh = m.getMesh(), np = mesh.numProp, vp = mesh.vertProperties, n = vp.length / np;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pos[i * 3] = vp[i * np]; pos[i * 3 + 1] = vp[i * np + 1]; pos[i * 3 + 2] = vp[i * np + 2]; }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
    geom.computeVertexNormals();
    m.delete();
    this.currentFileName = 'sample_boat_with_chimney.stl';
    this.currentFileRawName = 'sample_boat';
    this.lastSourceObjects = 0;
    this.setOriginalModel(geom, 0);
    window.dispatchEvent(new CustomEvent('meshdoc:model-loaded'));
  }

  /** Demo for the corner joint: two walls (80 x 12 x 50 mm) meeting at 90 degrees as one L-shaped solid, outer corner at the origin (Y-up, mm). */
  async loadSplitCorner() {
    const { loadManifold } = await import('./csg.js?v=2.0.0');
    const W = await loadManifold();
    const { Manifold } = W;
    const m = Manifold.cube([80, 50, 12], false).add(Manifold.cube([12, 50, 80], false));
    const mesh = m.getMesh(), np = mesh.numProp, vp = mesh.vertProperties, n = vp.length / np;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pos[i * 3] = vp[i * np]; pos[i * 3 + 1] = vp[i * np + 1]; pos[i * 3 + 2] = vp[i * np + 2]; }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
    geom.computeVertexNormals();
    m.delete();
    this.currentFileName = 'sample_corner_L.stl';
    this.currentFileRawName = 'sample_corner';
    this.lastSourceObjects = 0;
    this.setOriginalModel(geom, 0);
    window.dispatchEvent(new CustomEvent('meshdoc:model-loaded'));
  }

  showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status');
    toast.textContent = message;
    const hide = () => { toast.classList.add('is-leaving'); setTimeout(() => toast.remove(), 250); };
    toast.addEventListener('click', hide);
    container.appendChild(toast);
    // Fehler und Warnungen bleiben länger, mit der Textlänge
    const ms = type === 'error' ? Math.min(12000, 5000 + message.length * 55) : type === 'warning' ? 8000 : 3800;
    setTimeout(hide, ms);
  }

  showProgress(visible) {
    const bar = document.getElementById('progressBar');
    if (bar) bar.style.display = visible ? 'block' : 'none';
  }

  formatBytes(bytes) {
    if (!bytes) return '\u2014';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  /**
   * WebMCP (Web Model Context Protocol) & AI Agent Integration
   * Exposes standard programmatic tools for agentic browsing engines.
   */
  initAgentTools() {
    const tools = {
      diagnose_mesh: {
        name: 'diagnose_mesh',
        description: 'Analyzes the currently loaded 3D mesh and returns topology metrics (vertices, triangles, open holes, non-manifold edges, inverted normals, watertightness, dimensions in mm, volume in cm3).',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          if (!this.activeAnalysis) return { error: 'No active mesh loaded' };
          return {
            fileName: this.currentFileName,
            vertices: this.activeAnalysis.vertexCount,
            triangles: this.activeAnalysis.triangleCount,
            isWatertight: this.activeAnalysis.isWatertight,
            holesCount: this.activeAnalysis.boundaryEdgesCount,
            nonManifoldEdgesCount: this.activeAnalysis.nonManifoldEdgesCount,
            invertedNormalsCount: this.activeAnalysis.invertedEdgesCount,
            degenerateTriangles: this.activeAnalysis.degenerateTriangles,
            dimensions: this.activeAnalysis.dimensions,
            volumeCm3: this.activeAnalysis.volumeCm3
          };
        }
      },
      auto_repair_mesh: {
        name: 'auto_repair_mesh',
        description: 'Executes automated 3D mesh repair: caps open boundary holes, stitches non-manifold edges, and fixes inverted face normals for 3D slicing.',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          await this.runAutoRepair();
          return {
            status: 'repaired',
            diagnostics: await tools.diagnose_mesh.execute()
          };
        }
      },
      scale_mesh: {
        name: 'scale_mesh',
        description: 'Scales the 3D model uniformly by a given numeric factor (e.g. 10 for cm to mm, 25.4 for inches to mm, 0.5 for 50%).',
        parameters: {
          type: 'object',
          properties: {
            factor: { type: 'number', description: 'Scale multiplier' }
          },
          required: ['factor']
        },
        execute: async ({ factor }) => {
          const num = Number(factor);
          if (isNaN(num) || num <= 0) return { error: 'Invalid scale factor' };
          this.applyScale(num, 'agentTool');
          return {
            status: 'scaled',
            factor: num,
            diagnostics: await tools.diagnose_mesh.execute()
          };
        }
      },
      export_mesh: {
        name: 'export_mesh',
        description: 'Exports and downloads the active 3D model in STL (binary/ascii), 3MF, or Wavefront OBJ format.',
        parameters: {
          type: 'object',
          properties: {
            format: { type: 'string', enum: ['stl-binary', 'stl-ascii', '3mf', 'obj'] }
          },
          required: ['format']
        },
        execute: async ({ format = 'stl-binary' }) => {
          await this.exportModel(format);
          return { status: 'exported', format, fileName: this.currentFileName };
        }
      },
      center_on_bed: {
        name: 'center_on_bed',
        description: 'Centers the active 3D model in the middle of the 3D print bed (X=0, Y=0).',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          this.runCenterOnBed();
          return { status: 'centered' };
        }
      },
      drop_to_bed: {
        name: 'drop_to_bed',
        description: 'Drops the 3D model flush onto the print bed surface (Z=0).',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          this.runDropToBed();
          return { status: 'dropped_to_bed' };
        }
      }
    };

    window.agentTools = tools;
    window.__webmcp = {
      name: 'MeshDoc 3D Mesh Diagnostics & Repair',
      version: '1.8',
      capabilities: ['diagnose_mesh', 'auto_repair_mesh', 'scale_mesh', 'export_mesh', 'center_on_bed', 'drop_to_bed'],
      tools: Object.values(tools).map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters
      })),
      invoke: async (name, args) => {
        if (tools[name]) return await tools[name].execute(args);
        throw new Error(`Unknown tool: ${name}`);
      }
    };
    window.modelContext = window.__webmcp;
    if (typeof navigator !== 'undefined') {
      try {
        navigator.modelContext = window.modelContext;
      } catch (e) {}
    }
  }
}

// Bootstrap on DOM ready or immediately if already loaded
function initApp() {
  if (!window.meshApp) {
    window.meshApp = new App();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
