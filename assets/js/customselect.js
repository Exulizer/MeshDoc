// Eigenes Dropdown im Seitendesign statt Browser-Standard. Das echte <select> bleibt im DOM (unsichtbar) und liefert weiter Wert + change-Events.
const enhance = (sel) => {
  if (sel.dataset.cs) return; sel.dataset.cs = '1';
  const wrap = document.createElement('div'); wrap.className = 'cs';
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'cs-btn'; btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false');
  const lab = sel.getAttribute('aria-label'); if (lab) btn.setAttribute('aria-label', lab);
  const txt = document.createElement('span'); txt.className = 'cs-txt'; btn.appendChild(txt);
  const list = document.createElement('ul'); list.className = 'cs-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
  sel.parentNode.insertBefore(wrap, sel); wrap.append(btn, list, sel); sel.classList.add('cs-native'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  let act = -1;
  const opts = () => [...sel.options];
  const sync = () => { const o = sel.options[sel.selectedIndex]; txt.textContent = o ? o.textContent : ''; btn.disabled = sel.disabled; };
  const build = () => {
    list.textContent = '';
    opts().forEach((o, i) => {
      const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = o.textContent; li.dataset.i = i;
      if (o.disabled) li.setAttribute('aria-disabled', 'true');
      if (i === sel.selectedIndex) li.setAttribute('aria-selected', 'true');
      list.appendChild(li);
    }); sync();
  };
  const hint = (v) => sel.dispatchEvent(new CustomEvent('cs-preview', { detail: { value: v } }));   // hover / keyboard preview for pages that want it
  const mark = (i, quiet) => { act = i; if (!quiet && i >= 0 && sel.options[i]) hint(sel.options[i].value); [...list.children].forEach((li, k) => li.classList.toggle('is-act', k === i)); list.children[i]?.scrollIntoView({ block: 'nearest' }); };
  // Liste klappt im Fluss der Karte auf: die Karte wächst weich mit und nichts wird verdeckt
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let tm = 0;
  const open = () => { if (btn.disabled) return; clearTimeout(tm); build(); list.hidden = false; btn.setAttribute('aria-expanded', 'true'); wrap.classList.add('is-open');
    mark(sel.selectedIndex, true);
    if (reduce()) { list.style.maxHeight = ''; list.scrollIntoView({ block: 'nearest' }); return; }
    list.style.maxHeight = '0px'; list.style.opacity = '0'; list.style.overflow = 'hidden'; void list.offsetHeight;
    list.style.maxHeight = Math.min(320, list.scrollHeight) + 'px'; list.style.opacity = '1';
    tm = setTimeout(() => { list.style.maxHeight = ''; list.style.opacity = ''; list.style.overflow = ''; list.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 240); };
  const close = () => { if (list.hidden) return; hint(null); btn.setAttribute('aria-expanded', 'false'); wrap.classList.remove('is-open'); clearTimeout(tm);
    if (reduce()) { list.hidden = true; return; }
    list.style.overflow = 'hidden'; list.style.maxHeight = list.offsetHeight + 'px'; void list.offsetHeight; list.style.maxHeight = '0px'; list.style.opacity = '0';
    tm = setTimeout(() => { list.hidden = true; list.style.maxHeight = ''; list.style.opacity = ''; list.style.overflow = ''; }, 220); };
  const pick = (i) => { const o = sel.options[i]; if (!o || o.disabled) return; sel.selectedIndex = i; sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); sync(); close(); btn.focus(); };
  btn.addEventListener('click', () => (list.hidden ? open() : close()));
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('mouseover', (e) => { const li = e.target.closest('li'); if (li && !li.hasAttribute('aria-disabled')) mark(+li.dataset.i); });
  list.addEventListener('mouseleave', () => hint(null));
  // preventDefault: inside a <label> a click on the list would be forwarded to the button and re-open the list right after the pick
  list.addEventListener('click', (e) => { e.preventDefault(); const li = e.target.closest('li'); if (li) pick(+li.dataset.i); });
  btn.addEventListener('keydown', (e) => {
    const n = opts().length;
    if (list.hidden) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); } return; }
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); mark(Math.min(n - 1, act + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark(Math.max(0, act - 1)); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(act); }
    else if (e.key === 'Tab') close();
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
  new MutationObserver(() => { if (list.hidden) sync(); else build(); }).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
  sel.addEventListener('change', sync);
  // programmatic `select.value = …` does not fire events: wrap the setters for this element
  for (const p of ['value', 'selectedIndex']) { const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, p); Object.defineProperty(sel, p, { get() { return d.get.call(this); }, set(v) { d.set.call(this, v); sync(); }, configurable: true }); }
  build();
};
const run = () => document.querySelectorAll('select.select-input').forEach(enhance);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
