const axios = require('axios');
const { SIS_BASE_URL } = require('../config');
const { readSession, saveSession, isValidSessionId } = require('./session_service');
const crawlerService = require('./crawler_service');

const SIS_ORIGIN = 'https://sis.miva.university';
const SIS_CAS_GET_JWT = `${SIS_ORIGIN}/cas/getJWT`;
const REFRESH_URL = `${SIS_BASE_URL}/auth/refresh-token`;
const ME_URL = `${SIS_BASE_URL}/auth/me`;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0';

const REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh when < 5 min of access-token life left
const MOODLE_REMINT_MS = 45 * 60 * 1000; // mint a fresh MoodleSession after 45 min

const inflight = new Map();

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function decodeJwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function sisHeaders(extra = {}) {
  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/plain, */*',
    'Origin': SIS_ORIGIN,
    'Referer': `${SIS_ORIGIN}/`,
    'x-origin-portal': 'student',
    'User-Agent': USER_AGENT,
    ...extra
  };
}

/**
 * Accepts any of the shapes a student's browser/page can hand us and returns
 * { accessToken, refreshToken }. Nothing here is logged or echoed back.
 */
function parseConnectInput(body = {}) {
  let raw = body.authStorage ?? body.auth_storage ?? body.storage ?? body.storageState ?? body.state;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  if (raw && typeof raw === 'object') {
    const state = raw.state && typeof raw.state === 'object' ? raw.state : raw;
    return {
      accessToken: state.access_token || state.accessToken || null,
      refreshToken: state.refresh_token || state.refreshToken || null
    };
  }
  return {
    accessToken: body.access_token || body.accessToken || null,
    refreshToken: body.refresh_token || body.refreshToken || null
  };
}

async function refreshTokens(refreshToken) {
  let res;
  try {
    res = await axios.post(REFRESH_URL, { refresh_token: refreshToken }, { headers: sisHeaders(), timeout: 15000 });
  } catch (error) {
    if (error.response?.status === 401) throw httpError(401, 'Invalid or expired connect tokens');
    throw error;
  }
  const data = res.data?.data;
  if (!data?.access_token) throw httpError(502, 'Token refresh returned no access token');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken
  };
}

async function tokenWorks(accessToken) {
  try {
    const res = await axios.get(ME_URL, {
      headers: sisHeaders({ Authorization: `Bearer ${accessToken}` }),
      timeout: 15000,
      validateStatus: () => true
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

function getAuthStorageEntry(session) {
  const origin = (session.origins || []).find(o => o.origin === SIS_ORIGIN);
  if (!origin || !Array.isArray(origin.localStorage)) return null;
  return origin.localStorage.find(item => item.name === 'auth-storage') || null;
}

function getAuthState(session) {
  const entry = getAuthStorageEntry(session);
  if (!entry) return null;
  try {
    const parsed = JSON.parse(entry.value);
    return parsed?.state || null;
  } catch {
    return null;
  }
}

function setAuthTokens(session, accessToken, refreshToken) {
  const entry = getAuthStorageEntry(session);
  if (!entry) return;
  let parsed;
  try { parsed = JSON.parse(entry.value); } catch { parsed = { state: {}, version: 0 }; }
  if (!parsed.state) parsed.state = {};
  parsed.state.access_token = accessToken;
  if (refreshToken) parsed.state.refresh_token = refreshToken;
  entry.value = JSON.stringify(parsed);
}

function mergeCookies(existing, minted) {
  const mintedNames = new Set(minted.filter(c => c.domain.includes('miva.university')).map(c => `${c.domain}|${c.name}`));
  const kept = existing.filter(c => !(c.domain.includes('miva.university') && mintedNames.has(`${c.domain}|${c.name}`)));
  return [...kept, ...minted];
}

/**
 * POST /connect — turn an already-logged-in student's SIS tokens into a MivaX
 * session. The password is never involved.
 */
async function connect(body) {
  const { accessToken, refreshToken } = parseConnectInput(body);
  if (!accessToken && !refreshToken) {
    throw httpError(400, 'Provide the auth-storage value (access_token + refresh_token)');
  }
  // The CAS bridge requires both tokens, so an access token alone cannot connect.
  if (!refreshToken) {
    throw httpError(400, 'refresh_token is required — log in at sis.miva.university again to get a complete auth-storage');
  }

  let at = accessToken;
  let rt = refreshToken;
  const exp = at ? decodeJwtExp(at) : null;

  if (rt && (!at || (exp && exp - Date.now() < REFRESH_MARGIN_MS))) {
    const refreshed = await refreshTokens(rt);
    at = refreshed.accessToken;
    rt = refreshed.refreshToken;
  } else if (at && !(await tokenWorks(at))) {
    if (!rt) throw httpError(401, 'Access token is invalid or expired and no refresh_token was provided');
    const refreshed = await refreshTokens(rt);
    at = refreshed.accessToken;
    rt = refreshed.refreshToken;
  }

  if (!at) throw httpError(400, 'A valid access_token or refresh_token is required');

  try {
    const sessionId = await crawlerService.connectWithTokens(at, rt);
    return { sessionId, expiresInHours: 24 };
  } catch (error) {
    const status = error.status && error.status < 500 ? error.status : 401;
    throw httpError(status, error.message || 'Could not establish a MivaX session from those tokens');
  }
}

/**
 * Build the one-click CAS login link. The SIS CAS allowlist matches registered
 * service URLs by prefix, so the userinfo trick (`https://lms.miva.university@host/...`)
 * passes the check while the browser actually lands on our `/connect/cas` route.
 */
function buildCasConnectUrl(host) {
  const service = `https://lms.miva.university@${host}/connect/cas`;
  return {
    service,
    url: `${SIS_ORIGIN}/cas/login?service=${encodeURIComponent(service)}`
  };
}

/**
 * GET /connect/cas?ticket=ST-... — the CAS redirect lands here. Exchange the
 * single-use ticket for SIS tokens via the SIS CAS getJWT endpoint, then create
 * a normal MivaX session. No password is involved.
 */
async function connectFromTicket({ ticket, service }) {
  if (!ticket || !service) throw httpError(400, 'Missing CAS ticket or service');

  let res;
  try {
    res = await axios.get(SIS_CAS_GET_JWT, {
      params: { ticket, service },
      headers: sisHeaders(),
      timeout: 20000,
      validateStatus: () => true
    });
  } catch {
    throw httpError(502, 'Could not reach the SIS CAS service');
  }

  const data = res.data || {};
  if (res.status !== 200 || !data.access_token || !data.refresh_token) {
    const message = data.error === 'Service invalid'
      ? 'The CAS service did not match this server'
      : 'This connect link expired or was already used. Go back and try again.';
    throw httpError(401, message);
  }

  try {
    const sessionId = await crawlerService.connectWithTokens(data.access_token, data.refresh_token);
    return { sessionId };
  } catch (error) {
    const status = error.status && error.status < 500 ? error.status : 401;
    throw httpError(status, error.message || 'Could not establish a MivaX session from that ticket');
  }
}

function isConnectSession(session) {
  return !!(session && session.mivax && session.mivax.connect === true);
}

/**
 * Keep a connected session alive: refresh the access token when it is nearly
 * expired and re-mint the Moodle cookies when they are getting old. Best-effort
 * and never throws — callers proceed and let the normal 401 handling run.
 */
async function ensureFreshSession(sessionId) {
  if (!isValidSessionId(sessionId)) return;
  const session = readSession(sessionId);
  if (!isConnectSession(session)) return;

  const state = getAuthState(session);
  if (!state || !state.access_token) return;

  const exp = decodeJwtExp(state.access_token);
  const needsToken = !exp || exp - Date.now() < REFRESH_MARGIN_MS;
  const mintedAt = session.mivax.moodleMintedAt || 0;
  const hasMoodleCookie = (session.cookies || []).some(
    c => c.name === 'MoodleSession' && c.domain.includes('lms.miva.university') && c.value
  );
  const needsMoodle = !hasMoodleCookie || Date.now() - mintedAt > MOODLE_REMINT_MS;

  if (!needsToken && !needsMoodle) return;
  if (inflight.has(sessionId)) return inflight.get(sessionId);

  const job = (async () => {
    let at = state.access_token;
    let rt = state.refresh_token;

    if (needsToken) {
      if (!rt) return;
      const refreshed = await refreshTokens(rt);
      at = refreshed.accessToken;
      rt = refreshed.refreshToken;
    }

    let cookies = session.cookies || [];
    let moodleMinted = false;
    if (needsMoodle && rt) {
      cookies = mergeCookies(cookies, await crawlerService.mintMoodleCookies(at, rt));
      moodleMinted = true;
    }

    // Re-read so we don't clobber concurrent writes, then apply our changes.
    const latest = readSession(sessionId) || session;
    latest.cookies = cookies;
    setAuthTokens(latest, at, rt);
    latest.mivax = {
      ...(latest.mivax || {}),
      connect: true,
      moodleMintedAt: moodleMinted ? Date.now() : (latest.mivax?.moodleMintedAt || mintedAt)
    };
    saveSession(sessionId, latest);
  })()
    .catch(() => { /* keep the session; the route's own 401 handling takes over */ })
    .finally(() => inflight.delete(sessionId));

  inflight.set(sessionId, job);
  return job;
}

/** POST /connect/refresh/:sessionId — force a refresh + Moodle re-mint on demand. */
async function refreshSession(sessionId) {
  const session = readSession(sessionId);
  if (!session) throw httpError(404, 'Session not found');
  if (!isConnectSession(session)) throw httpError(400, 'Session was not created via /connect');

  const state = getAuthState(session);
  if (!state?.refresh_token) throw httpError(401, 'Connect session has no refresh token');

  const refreshed = await refreshTokens(state.refresh_token);
  const cookies = await crawlerService.mintMoodleCookies(refreshed.accessToken, refreshed.refreshToken);

  const latest = readSession(sessionId) || session;
  latest.cookies = mergeCookies(latest.cookies || [], cookies);
  setAuthTokens(latest, refreshed.accessToken, refreshed.refreshToken);
  latest.mivax = { ...(latest.mivax || {}), connect: true, moodleMintedAt: Date.now() };
  saveSession(sessionId, latest);
  return { refreshed: true, sessionId };
}

module.exports = {
  connect,
  connectFromTicket,
  buildCasConnectUrl,
  ensureFreshSession,
  refreshSession,
  isConnectSession,
  parseConnectInput
};
