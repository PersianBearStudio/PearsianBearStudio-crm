/*
 * App shell behaviour: mobile navigation drawer (toggle, overlay, Escape).
 * Plain external file on purpose - keeps script-src 'self' sufficient
 * (no inline scripts anywhere in the build output). The typed source for
 * theme behaviour lives in src/scripts/theme.ts (bundled as an external
 * module by Astro); this drawer script has no dependencies, so it stays here.
 */
(function () {
  var overlay = document.getElementById('drawer-overlay');

  function closeDrawer() {
    document.body.classList.remove('drawer-open');
    if (overlay) overlay.hidden = true;
  }

  document.addEventListener('click', function (event) {
    var target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-drawer-toggle]')) {
      event.preventDefault();
      var open = document.body.classList.toggle('drawer-open');
      if (overlay) overlay.hidden = !open;
    } else if (target.closest('[data-drawer-close]')) {
      closeDrawer();
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && document.body.classList.contains('drawer-open')) {
      closeDrawer();
    }
  });
})();
