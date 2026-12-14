(() => {
  const storageKey = 'briefly_owner_key';
  try { window.localStorage.removeItem('briefly.browser-links.v1'); } catch { /* old list cache is no longer used */ }
  let ownerKey = null;
  try { ownerKey = window.localStorage.getItem(storageKey); } catch { /* use a session-only key if storage is blocked */ }

  if (!/^[\da-f]{64}$/i.test(ownerKey || '')) {
    const bytes = new Uint8Array(32);
    window.crypto.getRandomValues(bytes);
    ownerKey = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    try { window.localStorage.setItem(storageKey, ownerKey); } catch { /* key remains available until this page closes */ }
  }

  window.BrieflyOwner = {
    fetch(input, init = {}) {
      const headers = new Headers(init.headers || {});
      headers.set('X-Owner-Key', ownerKey);
      return window.fetch(input, { ...init, headers });
    }
  };
})();
