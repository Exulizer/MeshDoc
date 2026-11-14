/**
 * Fine control for the sliders of the split tool.
 * - hold and drag: the value follows the movement relative to where you pressed (a click never jumps); the further the pointer
 *   is from the slider up or down, the finer it gets; Shift = extra fine
 * - mouse wheel over a slider: one step per notch (Shift = 5 steps)
 * Works by events only, so the tool's own `input` listeners keep working.
 */
const SEL = '.split-field input[type="range"], #splitPosRange';

function apply(el, v) {
  const min = Number(el.min || 0), max = Number(el.max || 100), step = Number(el.step) || 1;
  v = Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min));
  v = Math.round(v * 1e6) / 1e6;
  if (String(v) === el.value) return;
  el.value = String(v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

document.addEventListener('pointerdown', (e) => {
  const el = e.target instanceof Element ? e.target.closest(SEL) : null;
  if (!el || el.disabled || e.button !== 0) return;
  e.preventDefault();   // no jump to the click position, no native thumb drag
  el.focus({ preventScroll: true });
  const min = Number(el.min || 0), max = Number(el.max || 100), w = el.getBoundingClientRect().width || 200;
  const x0 = e.clientX, y0 = e.clientY, v0 = Number(el.value);
  el.classList.add('is-fine');
  const mv = (ev) => {
    const away = Math.abs(ev.clientY - y0), k = (1 / (1 + away / 25)) * (ev.shiftKey ? 0.1 : 1);
    apply(el, v0 + ((ev.clientX - x0) / w) * (max - min) * k);
  };
  const end = () => {
    el.classList.remove('is-fine');
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
}, true);

document.addEventListener('wheel', (e) => {
  const el = e.target instanceof Element ? e.target.closest(SEL) : null;
  if (!el || el.disabled || !e.deltaY) return;
  e.preventDefault();
  const step = Number(el.step) || 1;
  apply(el, Number(el.value) + (e.deltaY < 0 ? 1 : -1) * step * (e.shiftKey ? 5 : 1));
  clearTimeout(el._wt); el._wt = setTimeout(() => el.dispatchEvent(new Event('change', { bubbles: true })), 250);
}, { passive: false });
