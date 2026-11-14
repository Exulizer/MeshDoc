/**
 * i18n.js - German (DE) and English (EN) internationalization engine.
 * The texts live in i18n-de.js / i18n-en.js; a page only loads its own language, the other one is fetched on demand.
 */

const VERSION = '2.0.0';
const loadLang = (l) => import(`./i18n-${l}.js?v=${VERSION}`).then((m) => m.default);
const pageLang = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-page-lang') : null;

export const translations = {};
if (pageLang === 'de' || pageLang === 'en') translations[pageLang] = await loadLang(pageLang);
else { translations.de = await loadLang('de'); translations.en = await loadLang('en'); }   // tools / tests: both


export class I18n {
  static currentLang = 'de';

  static init() {
    // Static pages: "/" is German, "/en/" is English (data-page-lang on <html>).
    const pageLang = document.documentElement.getAttribute('data-page-lang');
    const urlParams = new URLSearchParams(window.location.search);
    const paramLang = urlParams.get('lang');

    // Legacy "/?lang=en" links -> the real English page
    if (pageLang === 'de' && paramLang === 'en' && /^https?:$/.test(window.location.protocol)) {
      window.location.replace('/en/' + window.location.hash);
      return;
    }

    this.currentLang = pageLang === 'en' ? 'en' : 'de';
    this.applyLanguage(this.currentLang);
    this.bindLanguageSwitcher();
  }

  /** 'repair' (default) or 'split' – set on <html data-page-mode> by the page and by the mode tabs */
  static pageMode() {
    return document.documentElement.getAttribute('data-page-mode') === 'split' ? 'split' : 'repair';
  }

  /** Each language/mode combination has its own URL: / , /en/ , /split/ , /en/split/ */
  static pagePath(lang, mode) {
    return (lang === 'en' ? '/en' : '') + (mode === 'split' ? '/split/' : '/');
  }

  static bindLanguageSwitcher() {
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const lang = e.currentTarget.dataset.lang;
        if (lang && lang !== this.currentLang) {
          this.setLanguage(lang);
        }
      });
    });
  }

  static setLanguage(lang) {
    if (lang !== 'de' && lang !== 'en') return;
    if (!translations[lang]) {   // the other language is loaded on first use
      loadLang(lang).then((d) => { translations[lang] = d; this.setLanguage(lang); }).catch(() => {});
      return;
    }
    this.currentLang = lang;
    try { localStorage.setItem('mesh3d_lang_preference', lang); } catch (e) {}
    try { setTimeout(() => document.dispatchEvent(new Event('languagechange')), 0); } catch (e) {}

    // Keep the address bar in step with the language without reloading (a loaded model must survive)
    try {
      if (/^https?:$/.test(window.location.protocol)) {
        const url = new URL(window.location);
        url.pathname = this.pagePath(lang, this.pageMode());
        url.searchParams.delete('lang');
        window.history.replaceState({}, '', url);
      }
    } catch (e) {
      // Ignore in non-browser environments
    }

    this.applyLanguage(lang);
  }

  static applyLanguage(lang) {
    const dict = translations[lang] || translations.en;
    document.documentElement.lang = lang;
    const mode = this.pageMode();
    const pageTitle = mode === 'split' ? dict.splitPageTitle : dict.pageTitle;
    const ogTitle = mode === 'split' ? dict.splitPageTitle : dict.ogTitle;
    const metaDescription = mode === 'split' ? dict.splitMetaDescription : dict.metaDescription;

    // Update Page Title
    if (pageTitle) {
      document.title = pageTitle;
      document.querySelector('meta[name="title"]')?.setAttribute('content', pageTitle);
    }

    // Update Meta Description
    if (metaDescription) {
      document.querySelector('meta[name="description"]')?.setAttribute('content', metaDescription);
      document.querySelector('meta[property="og:description"]')?.setAttribute('content', metaDescription);
      document.querySelector('meta[property="twitter:description"]')?.setAttribute('content', metaDescription);
    }

    // Update Open Graph & Twitter Titles
    if (ogTitle) {
      document.querySelector('meta[property="og:title"]')?.setAttribute('content', ogTitle);
      document.querySelector('meta[property="twitter:title"]')?.setAttribute('content', ogTitle);
    }

    // Update Open Graph Locale
    const ogLocale = document.querySelector('meta[property="og:locale"]');
    if (ogLocale) {
      ogLocale.setAttribute('content', lang === 'de' ? 'de_DE' : 'en_US');
    }

    // Update Self-Referencing Canonical Tag & Social URLs
    const canonicalHref = 'https://www.meshdoc.de' + this.pagePath(lang, mode);
    const canonicalLink = document.querySelector('link[rel="canonical"]');
    if (canonicalLink) {
      canonicalLink.setAttribute('href', canonicalHref);
    }
    const ogUrl = document.querySelector('meta[property="og:url"]');
    if (ogUrl) {
      ogUrl.setAttribute('content', canonicalHref);
    }
    const twitterUrl = document.querySelector('meta[property="twitter:url"]');
    if (twitterUrl) {
      twitterUrl.setAttribute('content', canonicalHref);
    }

    // Update Language Toggle buttons
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      if (btn.dataset.lang === lang) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    // Translate all elements with data-i18n
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (dict[key]) {
        el.innerHTML = dict[key];
      }
    });

    // Language-specific link targets
    document.querySelectorAll('[data-href-' + lang + ']').forEach((el) => {
      el.setAttribute('href', el.getAttribute('data-href-' + lang));
    });

    // Language-specific image files and alt texts
    document.querySelectorAll('[data-src-' + lang + ']').forEach((el) => {
      el.setAttribute('src', el.getAttribute('data-src-' + lang));
    });
    document.querySelectorAll('[data-i18n-alt]').forEach((el) => {
      const key = el.getAttribute('data-i18n-alt');
      if (dict[key]) el.setAttribute('alt', dict[key]);
    });

    // Translate placeholders
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (dict[key]) {
        el.setAttribute('placeholder', dict[key]);
      }
    });

    // Translate aria-labels
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      const key = el.getAttribute('data-i18n-aria');
      if (dict[key]) {
        el.setAttribute('aria-label', dict[key]);
      }
    });

    // Translate title/tooltips
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (dict[key]) {
        el.setAttribute('title', dict[key]);
      }
    });

    // Notify app of language change to update dynamic strings/labels
    if (window.meshApp && window.meshApp.onLanguageChange) {
      window.meshApp.onLanguageChange(lang);
    }
  }

  static t(key, params = {}) {
    const dict = translations[this.currentLang] || translations.en;
    let text = dict[key] || key;
    for (const [pKey, pVal] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${pKey}\\}`, 'g'), pVal);
    }
    return text;
  }
}

function initI18n() {
  I18n.init();
}

if (typeof window !== 'undefined') {
  window.I18n = I18n;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initI18n);
  } else {
    initI18n();
  }
}

