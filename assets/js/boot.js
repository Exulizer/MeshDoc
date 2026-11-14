/**
 * Tiny classic script that runs before first paint. It replaces the former inline scripts and inline event handlers so the
 * Content-Security-Policy does not need 'unsafe-inline' for scripts.
 */
(function () {
  // 1. Saved theme (avoids a flash of the wrong theme)
  try {
    var t = localStorage.getItem('mesh3d_theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: the dark default stays */ }

  // 2. Non-blocking stylesheet: the preload link becomes the stylesheet (was an inline onload handler)
  var links = document.querySelectorAll('link[rel="preload"][as="style"]');
  for (var i = 0; i < links.length; i++) links[i].rel = 'stylesheet';

  // 3. Warn when the page is opened from disk (file://), where ES modules and workers do not run
  document.addEventListener('DOMContentLoaded', function () {
    if (window.location.protocol === 'file:') {
      var w = document.getElementById('fileProtocolWarning');
      if (w) w.style.display = 'block';
    }
  });
})();
