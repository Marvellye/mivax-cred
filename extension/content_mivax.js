// Runs on mivax.marvelly.com.ng. Mirrors the connected sessionId into the page
// so any MivaX front-end on the same origin can pick it up without building a
// paste/enter-sessionId screen: localStorage.mivax_session + a window event.
(function () {
  function push(sessionId) {
    try {
      if (sessionId) localStorage.setItem('mivax_session', sessionId);
      else localStorage.removeItem('mivax_session');
    } catch { /* ignore */ }
    window.postMessage({ type: 'MIVAX_SESSION', sessionId: sessionId || null }, '*');
  }

  chrome.storage.local.get('sessionId').then(d => push(d.sessionId));
  chrome.storage.onChanged.addListener(changes => {
    if (changes.sessionId) push(changes.sessionId.newValue);
  });
})();
