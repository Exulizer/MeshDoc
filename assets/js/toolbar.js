// Werkzeug-Leiste unter dem Modus-Schalter (Reparatur · Bearbeiten · Teilen).
// Zusatzmodul: steuert nur die vorhandenen Bedienelemente per Klick und spiegelt deren Zustand. Fehlt dieses Skript, bleibt die alte Oberfläche unverändert.
import { I18n } from './i18n.js?v=2.0.0';
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const row = $('toolRow');
const modeBtn = (m) => document.querySelector(`.mode-tabs [data-mode="${m}"]`);
// Moduswechsel (Reparatur · Bearbeiten · Teilen) und Werkzeugwahl: die App-Fläche bleibt exakt dort, wo sie war.
// Ändert sich darüber die Höhe (Kopfbereich, Hinweise, Teilen wird nachgeladen), wird die Scrollposition sofort ohne Animation nachgeführt – kein Rutschen der Seitenleisten.
{   // steht ganz oben im Modul, damit die Messung vor dem Klick-Handler der Leiste läuft
  let pre = null, until = 0, raf = 0;
  const grid = () => document.querySelector('.dashboard-grid');
  const hold = () => {
    if (!pre || performance.now() > until) { pre = null; return; }
    const g = grid();
    if (g) { const d = g.getBoundingClientRect().top - pre.top; if (Math.abs(d) > 1) window.scrollBy({ top: d, behavior: 'instant' }); }
    raf = requestAnimationFrame(hold);
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('.mode-tabs .mode-tab, #toolRow button') || window.innerWidth <= 860 || window.scrollY <= 8) return;
    const g = grid(); if (!g) return;
    pre = { top: g.getBoundingClientRect().top }; until = performance.now() + 2500;
    cancelAnimationFrame(raf); raf = requestAnimationFrame(hold);
  }, true);
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((ev) => window.addEventListener(ev, (e) => { if (e.type === 'mousedown' && e.target.closest?.('.mode-tabs .mode-tab, #toolRow button')) return; pre = null; }, { passive: true }));
}


if (row) {
  const SHAPE = {   // Werkzeug -> Block im Geometrie-Reiter
    scale: () => $('toggleScaleDrawer')?.closest('.scale-section-wrapper'),
    overhang: () => $('toggleOverhangDrawer')?.closest('.overhang-section-wrapper'),
    decimate: () => $('btnDecimate')?.closest('.tool-section'),
    smooth: () => $('btnSmoothMesh')?.closest('.tool-section'),
  };
  const DRAWER = { scale: ['toggleScaleDrawer', 'scaleDrawerContent'], overhang: ['toggleOverhangDrawer', 'overhangDrawerContent'] };
  const st = { mode: 'repair', repair: 'repair', shape: 'scale' };
  let busy = false;

  const pageMode = () => (root.dataset.pageMode === 'split' ? 'split' : 'repair');
  const tabBtn = { repair: 'tabBtnRepair', shells: 'tabBtnShells', geometry: 'tabBtnGeometry' };
  const clickTab = (k) => { const b = $(tabBtn[k]); if (b && !b.classList.contains('active')) b.click(); };

  function showShape(tool) {
    st.shape = tool;
    Object.entries(SHAPE).forEach(([k, get]) => {
      const el = get(); if (!el) return;
      // der Block "Skalieren/Überhänge" steckt mit seinem Nachbarn in einem Abschnitt: nur der gewählte Teil bleibt sichtbar
      el.classList.toggle('tool-off', k !== tool);
    });
    const outer = $('toggleScaleDrawer')?.closest('.tool-section');
    if (outer) outer.classList.toggle('tool-off', tool !== 'scale' && tool !== 'overhang');
    const d = DRAWER[tool];
    if (d) { const h = $(d[0]), c = $(d[1]); if (h && c && c.style.display === 'none') h.click(); }
  }

  function render() {
    const m = st.mode;
    root.dataset.tools = m;
    row.hidden = false;
    row.querySelectorAll('.tool-group').forEach((g) => { g.hidden = g.dataset.toolsFor !== m; });
    document.querySelectorAll('.mode-tabs .mode-tab').forEach((t) => {
      const on = t.dataset.mode === m;
      t.classList.toggle('active', on);
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    const cur = m === 'repair' ? st.repair : m === 'shape' ? st.shape : '';
    row.querySelectorAll('[data-tool]').forEach((b) => {
      const g = b.closest('.tool-group').dataset.toolsFor;
      const on = g === m && b.dataset.tool === cur;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
    });
    mirrorSplit();
  }

  // Teilen: die Schritt-Leiste ist schon da und trägt den Zustand; die Kacheln zeigen sie nur noch an
  function mirrorSplit() {
    const src = $('splitTabs');
    row.querySelectorAll('[data-step]').forEach((b) => {
      const o = src?.querySelector(`[data-tab="${b.dataset.step}"]`);
      const lock = !o || o.getAttribute('aria-disabled') === 'true';
      b.setAttribute('aria-disabled', String(lock));
      b.classList.toggle('active', !!o && o.getAttribute('aria-selected') === 'true');
      b.classList.toggle('done', !!o && o.hasAttribute('data-done'));
      b.title = o?.title || '';
      const r = $(`splRail_${b.dataset.step}`), t = b.querySelector('.tl-r');
      if (t) t.textContent = r ? r.textContent : '';
    });
  }

  function go(mode) {
    busy = true;
    const was = st.mode;
    st.mode = mode;
    if (mode === 'split') {
      if (pageMode() !== 'split') modeBtn('split')?.click();   // vorhandene Logik: lädt Teilen ohne Neuladen, das Modell bleibt
    } else {
      if (pageMode() === 'split') modeBtn('repair')?.click();
      if (mode === 'shape') { clickTab('geometry'); showShape(st.shape); }
      else { clickTab(st.repair === 'shells' ? 'shells' : 'repair'); }
    }
    render();
    busy = false;
    if (was !== mode) requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  // Modus-Schalter: Reparatur und Bearbeiten bleiben auf der Seite (kein Neuladen, das Modell bleibt)
  document.addEventListener('click', (e) => {
    const t = e.target.closest?.('.mode-tabs .mode-tab');
    if (!t || e.button !== 0) return;
    const m = t.dataset.mode;
    if (m === 'shape') { e.preventDefault(); go('shape'); return; }
    if (m === 'repair') {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (pageMode() === 'split' && $('splitTabs')) { setTimeout(() => { if (pageMode() === 'repair' && st.mode === 'split') go('repair'); }, 0); return; }   // Teilen ist geladen: die vorhandene Logik wechselt zurück
      e.preventDefault();   // ein Klick auf einen Link zur selben Seite würde sonst neu laden und das Modell verwerfen
      go('repair'); return;
    }
    if (m === 'split') setTimeout(() => { if (pageMode() === 'split' && st.mode !== 'split') { st.mode = 'split'; render(); } }, 0);
  }, true);

  row.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.step) {
      if (b.getAttribute('aria-disabled') === 'true') return;
      $('splitTabs')?.querySelector(`[data-tab="${b.dataset.step}"]`)?.click();
      return;
    }
    const tool = b.dataset.tool, g = b.closest('.tool-group').dataset.toolsFor;
    if (g === 'repair') { st.repair = tool; clickTab(tool === 'shells' ? 'shells' : 'repair'); }
    else { clickTab('geometry'); showShape(tool); }
    render();
  });

  // Fremde Auslöser (z. B. Überhang-Knopf im Viewer, Teile nach der Analyse) wechseln die Seitenleiste selbst: Leiste nachführen
  const sync = () => {
    if (busy) return;
    if (pageMode() === 'split') { if (st.mode !== 'split') { st.mode = 'split'; render(); } else mirrorSplit(); return; }
    const act = document.querySelector('.sidebar-tab-btn.active')?.dataset.tab;
    if (st.mode === 'split') { st.mode = 'repair'; clickTab(st.repair === 'shells' ? 'shells' : 'repair'); render(); return; }   // zurück aus Teilen: Reparatur-Ansicht
    if (act === 'geometry') {
      st.mode = 'shape';
      if ($('overhangDrawerContent')?.style.display === 'flex') st.shape = 'overhang';
      showShape(st.shape);
    } else if (act === 'shells' || act === 'repair') {
      st.mode = 'repair'; st.repair = act;
      Object.values(SHAPE).forEach((get) => get()?.classList.remove('tool-off'));
      $('toggleScaleDrawer')?.closest('.tool-section')?.classList.remove('tool-off');
    }
    render();
  };
  const mo = new MutationObserver(sync);
  document.querySelectorAll('.sidebar-tab-btn').forEach((b) => mo.observe(b, { attributes: true, attributeFilter: ['class'] }));
  mo.observe(root, { attributes: true, attributeFilter: ['data-page-mode'] });
  // die Schritt-Leiste von Teilen wird erst beim ersten Öffnen eingesetzt (Vorlage): dann Kacheln anbinden
  const watchSplit = () => {
    const src = $('splitTabs'); if (!src || src._tb) return !!src;
    src._tb = 1;
    new MutationObserver(mirrorSplit).observe(src, { subtree: true, attributes: true, childList: true, characterData: true, attributeFilter: ['aria-selected', 'aria-disabled', 'data-done', 'title'] });
    mirrorSplit();
    return true;
  };
  if (!watchSplit()) { const w = new MutationObserver(() => { if (watchSplit()) w.disconnect(); }); w.observe(document.body, { childList: true, subtree: true }); }
  // Beschriftung der Schritte ändert sich ohne Attribute (renderRail): leichtgewichtig nachziehen
  setInterval(() => { if (st.mode === 'split') mirrorSplit(); }, 600);

  sync();
  if (pageMode() === 'split') { st.mode = 'split'; }
  render();
}

// Leiste klebt oben, solange die App sichtbar ist; danach (SEO-Texte darunter) blendet sie aus
const nav = $('navSticky');
if (nav) {
  const grid = document.querySelector('.dashboard-grid');
  let tick = false;
  const upd = () => {
    tick = false;
    const h = nav.offsetHeight;
    const vc = document.querySelector('.dashboard-grid > .viewer-card');   // Viewer ganz aus dem Bild: der schwebende "Auto-Reparatur starten"-Knopf blendet aus
    if (vc) {
      const vb = vc.getBoundingClientRect().bottom;
      document.body.classList.toggle('viewer-gone', vb <= 0);
    }
    const off = innerWidth > 860 ? 18 : 0;   // Abstand zum oberen Rand, auch beim Kleben (wie in der Ruhelage nach dem Laden): kein Rutschen nach oben
    root.style.setProperty('--nav-h', (h + off) + 'px');   // Viewer und Leiste teilen sich den oberen Rand
    nav.classList.toggle('is-top', nav.getBoundingClientRect().top <= 24 && window.scrollY > 8);   // auch in der Ruhelage nach dem Laden (18 px Abstand): Kaffee, Sprache, Theme zeigen
    nav.classList.toggle('is-stuck', nav.getBoundingClientRect().top <= off + 1 && window.scrollY > 8);
    // Ende der App = unterer Rand der sichtbaren App-Fläche (am Handy ersetzt der Teilen-Hinweis die App); ist nichts davon sichtbar, bleibt die Leiste stehen
    const app = [grid, $('splitPhoneNotice')].filter((el) => el && el.getBoundingClientRect().height > 0);
    nav.classList.toggle('is-away', app.length > 0 && Math.max(...app.map((el) => el.getBoundingClientRect().bottom)) < h + 24);
  };
  const req = () => { if (!tick) { tick = true; requestAnimationFrame(upd); } };
  window.addEventListener('scroll', req, { passive: true });
  window.addEventListener('resize', req);
  new MutationObserver(req).observe(root, { attributes: true, attributeFilter: ['data-model', 'data-page-mode'] });
  nav.querySelector('[data-proxy]')?.addEventListener('click', (e) => { $(e.currentTarget.dataset.proxy)?.click(); });
  upd();
}

// Split-Seiten haben im HTML nur eine H1 ("MeshDoc Teilen"); die H1 der Reparatur kommt beim Wechsel dazu, die von Teilen geht in die Vorlage zurück
{
  const swap = () => {
    const mode = root.dataset.pageMode === 'split' ? 'split' : 'repair';
    const tpl = document.querySelector('template[data-h1-tpl]');
    if (mode === 'repair' && tpl) { tpl.replaceWith(tpl.content); I18n.applyLanguage(I18n.currentLang); }
  };
  new MutationObserver(swap).observe(root, { attributes: true, attributeFilter: ['data-page-mode'] });
  swap();
}

// Nach dem Laden (Demo oder eigene Datei): Seite gleitet hoch, Kopf und Hinweis verschwinden, die Leiste steht oben und die App ist im Bild.
// Eigene zeitgesteuerte Animation (Ease-in-out): bleibt auch ruhig, wenn der Browser gerade das Modell aufbaut; wartet kurz, bis das Laden durch ist.
{
  let raf = 0;
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((ev) => window.addEventListener(ev, () => { if (raf) stop(); }, { passive: true }));
  const settle = (force) => {
    const n = $('navSticky'); if (!n) return;
    setTimeout(() => requestAnimationFrame(() => {
      // Ziel: App-Fläche beginnt direkt unter der Leiste (gemessen am Raster, nicht an der klebenden Leiste); wird je Bild neu berechnet, falls sich das Layout noch setzt
      const g = document.querySelector('.dashboard-grid');
      const gap = innerWidth < 768 ? 10 : 18;   // etwas Luft über der Leiste, damit sie nicht am Rand klebt
      const gTop = () => (g ? g.getBoundingClientRect().top + window.scrollY : 0);
      const r0 = n.getBoundingClientRect();
      const lead = g && window.scrollY <= 8 ? gTop() - (r0.top + window.scrollY) : n.offsetHeight + 16;   // Abstand Leistenoberkante -> App (nur messbar, solange die Seite oben steht; sonst Leistenhöhe + 16)
      const target = () => Math.max(0, Math.round(g ? gTop() - lead - gap : n.getBoundingClientRect().top + window.scrollY - gap));
      const from = window.scrollY;
      if (g && g.getBoundingClientRect().top < n.offsetHeight + 14) force = true;   // App-Fläche steckt schon unter der Leiste (z. B. durch einen früheren Sprung): immer zurück in die Ruhelage
      if (force ? Math.abs(from - target()) <= 4 : from >= target() - 4) return;   // nach dem Laden: schon weiter unten nicht zurückholen; nach dem Moduswechsel: Ruhelage herstellen
      stop();
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;   // "weniger Bewegung": kürzer, aber kein Sprung
      const dur = calm ? 500 : Math.min(1100, Math.max(650, (target() - from) * 2.2)), t0 = performance.now();
      const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      const step = (now) => {
        const k = Math.min(1, (now - t0) / dur);
        window.scrollTo(0, from + (target() - from) * ease(k));
        raf = k < 1 ? requestAnimationFrame(step) : 0;
      };
      raf = requestAnimationFrame(step);
    }), force ? 450 : 350);
  };
  window.addEventListener('meshdoc:model-loaded', () => settle(false));
}
