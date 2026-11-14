/**
 * site-preferences.js - storage notice (information only)
 * MeshDoc stores only technically necessary data in the browser (language, theme, this notice).
 * No tracking, no third parties -> no consent choice is required; the notice is informational.
 */

import { I18n } from './i18n.js?v=2.0.0';

// New key on purpose: the old banner used 'mesh3d_preferences_v1', so everybody who had clicked it before
// (and every browser still holding that entry) would never see the new notice.
const STORAGE_KEY = 'meshdoc_notice_v2';
const LEGACY_KEY = 'mesh3d_preferences_v1';

function getBanner() {
  return document.getElementById('siteNoticeBanner');
}

export function showPreferences() {
  const banner = getBanner();
  if (banner) {
    banner.classList.add('show');
    banner.style.display = 'block';
  }
}

export function hidePreferences() {
  const banner = getBanner();
  if (banner) {
    banner.classList.remove('show');
    banner.style.display = 'none';
  }
}

function persistNoticeSeen() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ essential: true, date: new Date().toISOString() }));
  } catch (e) {
    // storage blocked: notice simply shows again next time
  }
}

export function dismissNotice() {
  persistNoticeSeen();
  hidePreferences();
  if (window.meshApp?.showToast) {
    window.meshApp.showToast(I18n.t('toastCookieSaved'), 'info');
  }
}

window.openPreferences = (e) => {
  if (e && e.preventDefault) e.preventDefault();
  showPreferences();
};

function init() {
  document.getElementById('btnNoticeAcceptAll')?.addEventListener('click', (e) => {
    e.preventDefault();
    dismissNotice();
  });

  document.getElementById('btnNoticeClose')?.addEventListener('click', (e) => {
    e.preventDefault();
    persistNoticeSeen();
    hidePreferences();
  });

  document.getElementById('btnOpenPrivacySettings')?.addEventListener('click', (e) => {
    e.preventDefault();
    showPreferences();
  });

  let seen = false;
  try {
    localStorage.removeItem(LEGACY_KEY);
    seen = !!localStorage.getItem(STORAGE_KEY);
  } catch (e) {
    seen = false;
  }
  if (seen) hidePreferences(); else showPreferences();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
