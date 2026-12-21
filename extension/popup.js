const $ = id => document.getElementById(id);

let currentSid = null;

function render(status) {
  const { sessionId, lastError, apiBase } = status || {};
  currentSid = sessionId || null;
  const dot = $('dot');
  $('apiBase').value = apiBase || 'https://mivax.marvelly.com.ng';

  if (sessionId) {
    dot.className = 'dot ok';
    $('sub').textContent = 'Connected. Your MivaX session is active.';
    $('sid').textContent = sessionId;
    $('copyBtn').disabled = false;
    $('connectBtn').textContent = 'Reconnect';
    $('hint').textContent = 'Use this sessionId anywhere the MivaX API asks for one. It renews itself while your SIS login is valid.';
  } else {
    dot.className = lastError ? 'dot err' : 'dot';
    $('sub').textContent = lastError ? 'Not connected yet.' : 'Waiting for your Miva SIS login.';
    $('sid').textContent = 'Not connected';
    $('copyBtn').disabled = true;
    $('connectBtn').textContent = 'Connect now';
    $('hint').textContent = 'Open sis.miva.university and sign in. This extension connects automatically and keeps the MivaX session alive. No password is entered here.';
  }

  if (lastError) {
    $('err').hidden = false;
    $('err').textContent = lastError;
  } else {
    $('err').hidden = true;
    $('err').textContent = '';
  }
}

async function refresh() {
  const status = await chrome.runtime.sendMessage({ type: 'status' });
  render(status);
}

$('copyBtn').addEventListener('click', async () => {
  if (!currentSid) return;
  try {
    await navigator.clipboard.writeText(currentSid);
    $('sub').textContent = 'Copied sessionId to clipboard.';
  } catch {
    $('err').hidden = false;
    $('err').textContent = 'Clipboard blocked. Select the sessionId above and copy it manually.';
  }
});

$('connectBtn').addEventListener('click', async () => {
  const btn = $('connectBtn');
  btn.disabled = true;
  btn.textContent = 'Connecting...';
  $('dot').className = 'dot busy';
  $('err').hidden = true;
  try {
    const tabs = await chrome.tabs.query({ url: 'https://sis.miva.university/*' });
    if (!tabs.length) {
      $('err').hidden = false;
      $('err').textContent = 'No SIS tab is open. Click "Open SIS", sign in, then press Reconnect (it usually connects by itself).';
      return;
    }
    const tab = tabs[tabs.length - 1];
    let grabbed = null;
    // The content script may still be loading on a freshly opened SIS tab.
    for (let attempt = 0; attempt < 4 && !grabbed; attempt++) {
      try {
        grabbed = await chrome.tabs.sendMessage(tab.id, { type: 'grab' });
      } catch {
        grabbed = null;
        await new Promise(r => setTimeout(r, 500));
      }
    }
    if (!grabbed) {
      // Content script may not be injected on a stale SIS tab; reload it once.
      await chrome.tabs.reload(tab.id);
      $('err').hidden = false;
      $('err').textContent = 'Reloading the SIS tab. Stay logged in, then reopen this popup.';
      return;
    }
    if (!grabbed.hasLogin) {
      $('err').hidden = false;
      $('err').textContent = 'You are not logged in at sis.miva.university. Sign in there first, then press Reconnect.';
      return;
    }
    // Give the background worker a moment to finish the CAS bridge, then show state.
    await new Promise(r => setTimeout(r, 4000));
    await refresh();
  } finally {
    btn.disabled = false;
    btn.textContent = currentSid ? 'Reconnect' : 'Connect now';
  }
});

$('openSis').addEventListener('click', () => chrome.tabs.create({ url: 'https://sis.miva.university' }));
$('openMivax').addEventListener('click', () => chrome.tabs.create({ url: $('apiBase').value.replace(/\/+$/, '') + '/' }));

$('apiBase').addEventListener('change', async () => {
  const value = $('apiBase').value.trim() || 'https://mivax.marvelly.com.ng';
  await chrome.storage.local.set({ apiBase: value.replace(/\/+$/, ''), fp: null });
  await refresh();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') refresh();
});

refresh();
