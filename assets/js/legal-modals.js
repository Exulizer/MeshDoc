/**
 * legal-modals.js - accessible modals (What's New, Contact): focus trap, ESC, focus return
 */

import { I18n } from './i18n.js?v=2.0.0';

let lastTrigger = null;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function visibleModal() {
  return Array.from(document.querySelectorAll('.modal-backdrop')).find((m) => m.style.display === 'flex') || null;
}

export function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  // The release notes are not part of the page text; they are inserted on first open.
  const tpl = modalId === 'modalWhatsNew' ? document.getElementById('tplChangelog') : null;
  if (tpl) { tpl.replaceWith(tpl.content); I18n.applyLanguage(I18n.currentLang); }
  lastTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  if (modalId === 'modalContact') {
    const alertBox = document.getElementById('contactFormAlert');
    if (alertBox) {
      alertBox.style.display = 'none';
      alertBox.innerHTML = '';
      alertBox.className = 'contact-form-alert';
    }
  }
  const visible = (el) => el.offsetParent !== null && !/contact_hp|website/.test(el.id + el.name);
  const first = Array.from(modal.querySelectorAll('input, textarea')).find(visible)
    || Array.from(modal.querySelectorAll(FOCUSABLE)).find(visible);
  if (first) setTimeout(() => first.focus(), 60);
}

export function closeModal(modalId) {
  const modal = typeof modalId === 'string' ? document.getElementById(modalId) : modalId;
  if (!modal) return;
  modal.style.display = 'none';
  if (!visibleModal()) document.body.style.overflow = '';
  if (lastTrigger && document.contains(lastTrigger)) {
    lastTrigger.focus();
  }
  lastTrigger = null;
}

window.openModal = (id, e) => {
  if (e && e.preventDefault) e.preventDefault();
  openModal(id);
};
window.closeModal = closeModal;

/** once per day: the release notes of the current version open after the page has loaded.
 *  Not on the first visit (storage notice not confirmed yet, so crawlers never see it) and not in automated browsers. */
function showWhatsNewDaily() {
  const KEY = 'meshdoc.whatsnew.day';
  try {
    if (navigator.webdriver || !localStorage.getItem('meshdoc_notice_v2')) return;
    const ver = document.querySelector('.version-tag')?.textContent.trim() || '';
    const today = new Date().toLocaleDateString('sv') + ' ' + ver;   // local day + version: a new version shows once more the same day
    if (localStorage.getItem(KEY) === today) return;
    setTimeout(() => {
      const modal = document.getElementById('modalWhatsNew');
      if (!modal || visibleModal() || document.getElementById('siteNoticeBanner')?.classList.contains('show')) return;
      try { localStorage.setItem(KEY, today); } catch (_) { /* ignore */ }
      modal.classList.add('latest-only');
      openModal('modalWhatsNew');
    }, 1500);
  } catch (_) { /* storage blocked: no daily notice */ }
}

function init() {
  document.querySelectorAll('[data-open-modal]').forEach((trigger) => {
    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      const id = trigger.getAttribute('data-open-modal');
      if (id === 'modalWhatsNew') document.getElementById(id)?.classList.remove('latest-only');   // opened by hand: the whole history
      openModal(id);
    });
  });

  document.getElementById('btnChangelogAll')?.addEventListener('click', () => document.getElementById('modalWhatsNew')?.classList.remove('latest-only'));
  showWhatsNewDaily();

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });

  document.querySelectorAll('.modal-close-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const modal = btn.closest('.modal-backdrop');
      if (modal) closeModal(modal);
    });
  });

  window.addEventListener('keydown', (e) => {
    const modal = visibleModal();
    if (!modal) return;
    if (e.key === 'Escape') {
      closeModal(modal);
    } else if (e.key === 'Tab') {
      const items = Array.from(modal.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
