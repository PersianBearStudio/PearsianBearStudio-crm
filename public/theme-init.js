/*
 * Pre-paint appearance bootstrap (no flash). THE only reader of the theme
 * and density preferences before first paint. Resolves the stored theme
 * (dark | light | system) and applies both attributes on <html>.
 *
 * Storage keys must match STORAGE_KEYS in src/lib/keys.ts
 * ('pbs.crm.theme', 'pbs.crm.density') - kept literal here because this
 * file runs before any module loads. The interactive side is
 * src/scripts/theme.ts, which writes these same keys together with the
 * settings record.
 */
(function () {
  var THEME_KEY = 'pbs.crm.theme';
  var DENSITY_KEY = 'pbs.crm.density';

  function read(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  var stored = read(THEME_KEY);

  var theme = 'dark';
  if (stored === 'light' || stored === 'dark') {
    theme = stored;
  } else if (stored === 'system') {
    try {
      theme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (e) {
      theme = 'dark';
    }
  }

  document.documentElement.setAttribute('data-theme', theme);

  var density = read(DENSITY_KEY);
  if (density === 'compact' || density === 'comfortable') {
    document.documentElement.setAttribute('data-density', density);
  }
})();
