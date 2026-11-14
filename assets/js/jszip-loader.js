// JSZip is only needed for 3MF files, so it loads on first use instead of with the page.
let pending = null;

export function loadJSZip() {
  if (typeof window === 'undefined') return Promise.reject(new Error('JSZip needs a browser'));
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!pending) {
    pending = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/jszip/jszip.min.js', import.meta.url).href;
      s.onload = () => resolve(window.JSZip);
      s.onerror = () => { pending = null; reject(new Error('JSZip could not be loaded')); };
      document.head.appendChild(s);
    });
  }
  return pending;
}
