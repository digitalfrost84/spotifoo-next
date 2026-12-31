try {
  window.__spotifooHeadMs = typeof performance !== 'undefined' ? performance.now() : 0;
  var raw = localStorage.getItem('spotifoo-next.settings.v1');
  if (raw) {
    var saved = JSON.parse(raw);
    if (saved && (saved.colorMode === 'light' || saved.colorMode === 'dark')) {
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = saved.colorMode;
    }
  }
} catch (_e) {}
