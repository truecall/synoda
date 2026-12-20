// Runs before paint; keeps CSP script-src 'self' (no inline scripts).
(function () {
  try {
    var saved = localStorage.getItem('synoda.theme') || 'system';
    var dark =
      saved === 'dark' ||
      (saved === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  } catch (e) {
    /* localStorage may be unavailable — default theme is fine */
  }
})();
