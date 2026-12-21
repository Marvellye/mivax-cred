// Runs on sis.miva.university. Watches the SIS login state (zustand persist keys
// `auth-storage` / `v2-auth-storage`) and hands the token pair to the MivaX
// background worker. Nothing is ever typed, pasted or read from the login form.
(function () {
  const KEYS = ['auth-storage', 'v2-auth-storage'];
  let lastRaw = null;
  let lastAttempt = 0;
  let pending = false;

  function read() {
    for (const key of KEYS) {
      let raw = null;
      try { raw = localStorage.getItem(key); } catch { /* ignore */ }
      if (!raw) continue;
      try {
        const state = (JSON.parse(raw).state) || {};
        const access = state.access_token || state.accessToken;
        const refresh = state.refresh_token || state.refreshToken;
        if (access && refresh) return raw;
      } catch { /* ignore bad json */ }
    }
    return null;
  }

  async function sync(force) {
    if (pending) return;
    const raw = read();
    if (!raw || (!force && raw === lastRaw)) return;
    // Throttle retries when the API is unreachable.
    if (!force && Date.now() - lastAttempt < 15000) return;
    pending = true;
    lastAttempt = Date.now();
    try {
      const res = await chrome.runtime.sendMessage({ type: 'connect', authStorage: raw, force: !!force });
      if (res && (res.ok || res.unchanged)) lastRaw = raw;
    } catch { /* worker not ready yet, next tick retries */ }
    pending = false;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'grab') {
      const raw = read();
      if (raw) sync(true);
      sendResponse({ hasLogin: !!raw });
    }
  });

  // Initial check plus a cheap poll: the SIS refreshes tokens in localStorage
  // in place, which does not fire the `storage` event in the same tab.
  sync(false);
  setInterval(() => sync(false), 4000);
  window.addEventListener('storage', () => sync(false));
})();
