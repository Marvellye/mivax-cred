const DEFAULT_API = 'https://mivax.marvelly.com.ng';
const inflight = new Map();

async function apiBase() {
  const { apiBase } = await chrome.storage.local.get('apiBase');
  return (apiBase || DEFAULT_API).replace(/\/+$/, '');
}

function setBadge(state) {
  const map = {
    on: { text: 'ON', color: '#2ea043', title: 'MivaX connected' },
    busy: { text: '...', color: '#4f8cff', title: 'Connecting to MivaX...' },
    err: { text: '!', color: '#d9534f', title: 'MivaX connect failed' },
    idle: { text: '', color: '#8b98a5', title: 'MivaX Connect - sign in at sis.miva.university' }
  };
  const s = map[state] || map.idle;
  chrome.action.setBadgeText({ text: s.text });
  chrome.action.setBadgeBackgroundColor({ color: s.color });
  chrome.action.setTitle({ title: s.title });
}

async function connect(authStorage, { force = false } = {}) {
  const store = await chrome.storage.local.get(['fp', 'sessionId', 'refreshTokenHash']);
  // A refresh token fingerprint lets us skip repeat connects; tokens are never stored.
  const m = String(authStorage || '').match(/"refresh_?[Tt]oken"\s*:\s*"([^"]+)"/);
  const refresh = m ? m[1] : '';
  let fp = 0;
  for (let i = 0; i < refresh.length; i++) fp = ((fp << 5) - fp + refresh.charCodeAt(i)) | 0;
  const fpStr = String(fp);

  if (!force && store.sessionId && store.fp === fpStr) {
    setBadge('on');
    return { ok: true, sessionId: store.sessionId, unchanged: true };
  }
  // Coalesce concurrent calls (e.g. several SIS tabs firing at once).
  if (inflight.has(fpStr)) return inflight.get(fpStr);

  setBadge('busy');
  const job = (async () => {
  try {
    const res = await fetch((await apiBase()) + '/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authStorage })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.sessionId) {
      throw new Error(data.error || ('HTTP ' + res.status));
    }
    const prev = await chrome.storage.local.get('sessionId');
    if (prev.sessionId && prev.sessionId !== data.sessionId) {
      // Best effort: drop the superseded session so it does not linger server-side.
      fetch((await apiBase()) + '/login?sessionId=' + encodeURIComponent(prev.sessionId), { method: 'DELETE' }).catch(() => {});
    }
    await chrome.storage.local.set({
      sessionId: data.sessionId,
      connectedAt: Date.now(),
      fp: fpStr,
      lastError: null
    });
    setBadge('on');
    return { ok: true, sessionId: data.sessionId };
  } catch (error) {
    await chrome.storage.local.set({ lastError: error.message || 'Connect failed' });
    setBadge('err');
    return { ok: false, error: error.message || 'Connect failed' };
  }
  })().finally(() => inflight.delete(fpStr));
  inflight.set(fpStr, job);
  return job;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'connect' && msg.authStorage) {
    connect(msg.authStorage, { force: !!msg.force }).then(sendResponse);
    return true;
  }
  if (msg.type === 'status') {
    chrome.storage.local.get(['sessionId', 'connectedAt', 'lastError', 'apiBase']).then(d => {
      sendResponse({ ...d, apiBase: d.apiBase || DEFAULT_API });
    });
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(async () => {
  const { sessionId, lastError } = await chrome.storage.local.get(['sessionId', 'lastError']);
  setBadge(sessionId ? 'on' : (lastError ? 'err' : 'idle'));
});
