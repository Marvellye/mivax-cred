const { chromium } = require('playwright');
const axios = require('axios');
const crypto = require('crypto');
const { SIS_BASE_URL } = require('../config');
const {
  getAuthHeaders,
  saveSession,
  SessionExpiredError
} = require('./session_service');
const { proxyImg } = require('../utils/proxy_img');

const SIS_ORIGIN = 'https://sis.miva.university';
const SIS_LOGIN_URL = `${SIS_BASE_URL}/auth/login`;
const CAS_TICKET_URL = `${SIS_ORIGIN}/cas/generateServiceTicket`;
const LMS_LOGIN_URL = 'https://lms.miva.university/login/index.php?authCASattras=CASattras';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0';

let browser;

async function getBrowser() {
  if (!browser || !browser.isConnected()) {
    browser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage'
      ]
    });
    const launched = browser;
    launched.on('disconnected', () => {
      if (browser === launched) browser = null;
    });
  }
  return browser;
}

// ---------------------------------------------------------------------------
// Minimal cookie jar so the CAS redirect chain can be replayed with plain
// HTTP requests, without starting a browser.
// ---------------------------------------------------------------------------
class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  _key(cookie) {
    return `${cookie.domain}|${cookie.path}|${cookie.name}`;
  }

  capture(urlString, setCookieHeader) {
    if (!setCookieHeader) return;
    const hostname = new URL(urlString).hostname;
    const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];

    for (const header of headers) {
      const parts = String(header).split(';');
      const first = parts.shift() || '';
      const eq = first.indexOf('=');
      if (eq <= 0) continue;

      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      let domain = hostname;
      let path = '/';
      let expires = -1;
      let httpOnly = false;
      let secure = false;
      let sameSite = 'Lax';
      let maxAge = null;

      for (const attr of parts) {
        const idx = attr.indexOf('=');
        const key = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
        const val = idx === -1 ? '' : attr.slice(idx + 1).trim();

        if (key === 'domain' && val) domain = val.replace(/^\./, '').toLowerCase();
        else if (key === 'path' && val) path = val;
        else if (key === 'expires') {
          const parsed = Date.parse(val);
          if (!Number.isNaN(parsed)) expires = Math.floor(parsed / 1000);
        } else if (key === 'max-age') {
          const parsed = parseInt(val, 10);
          if (!Number.isNaN(parsed)) maxAge = parsed;
        } else if (key === 'httponly') httpOnly = true;
        else if (key === 'secure') secure = true;
        else if (key === 'samesite') {
          const lower = val.toLowerCase();
          if (lower === 'strict') sameSite = 'Strict';
          else if (lower === 'none') sameSite = 'None';
          else sameSite = 'Lax';
        }
      }

      if (maxAge !== null) {
        expires = maxAge <= 0 ? 0 : Math.floor(Date.now() / 1000) + maxAge;
      }

      const cookie = { name, value, domain, path, expires, httpOnly, secure, sameSite };
      this.cookies.set(this._key(cookie), cookie);
    }
  }

  headerFor(urlString) {
    const url = new URL(urlString);
    const now = Math.floor(Date.now() / 1000);
    const matches = [];

    for (const c of this.cookies.values()) {
      if (c.expires !== -1 && c.expires <= now) continue;
      if (c.secure && url.protocol !== 'https:') continue;
      const hostOk = url.hostname === c.domain || url.hostname.endsWith(`.${c.domain}`);
      if (!hostOk) continue;
      const pathPrefix = c.path.endsWith('/') ? c.path : `${c.path}/`;
      if (url.pathname !== c.path && !url.pathname.startsWith(pathPrefix)) continue;
      matches.push(c);
    }

    matches.sort((a, b) => b.path.length - a.path.length);
    return matches.map(c => `${c.name}=${c.value}`).join('; ');
  }

  toPlaywrightCookies() {
    const now = Math.floor(Date.now() / 1000);
    const out = [];
    for (const c of this.cookies.values()) {
      if (c.expires !== -1 && c.expires <= now) continue;
      out.push({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        expires: c.expires,
        httpOnly: c.httpOnly,
        secure: c.secure,
        sameSite: c.sameSite
      });
    }
    return out;
  }
}

async function jarRequest(jar, config) {
  const cookieHeader = jar.headerFor(config.url);
  const headers = { 'User-Agent': USER_AGENT, ...(config.headers || {}) };
  if (cookieHeader) headers.Cookie = headers.Cookie ? `${headers.Cookie}; ${cookieHeader}` : cookieHeader;

  const response = await axios.request({
    timeout: 15000,
    ...config,
    headers,
    maxRedirects: 0,
    validateStatus: () => true
  });
  jar.capture(config.url, response.headers && response.headers['set-cookie']);
  return response;
}

async function fetchLoginTokens(username, password) {
  const response = await fetch(SIS_LOGIN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'Origin': SIS_ORIGIN,
      'Referer': `${SIS_ORIGIN}/`,
      'User-Agent': USER_AGENT,
      'x-origin-portal': 'student'
    },
    body: JSON.stringify({ email: username, password })
  });

  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const err = new Error(`Login failed: ${response.status}`);
    err.status = response.status >= 400 && response.status < 500 ? 401 : 500;
    throw err;
  }
  if (!data?.data?.access_token) {
    throw new Error('Login failed: malformed response');
  }
  return data;
}

/**
 * Browserless login: replay the same calls the SIS frontend makes.
 * 1. POST SIS credentials -> JWT tokens
 * 2. POST SIS CAS bridge -> service ticket for the LMS login URL
 * 3. GET LMS login URL with ?ticket=... -> MoodleSession cookie + redirect to /my/
 */
async function loginViaHttp(authData) {
  const accessToken = authData.data.access_token;
  const refreshToken = authData.data.refresh_token;
  const jar = new CookieJar();

  const ticketRes = await jarRequest(jar, {
    method: 'POST',
    url: CAS_TICKET_URL,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'Origin': SIS_ORIGIN,
      'Referer': `${SIS_ORIGIN}/cas/login?service=${encodeURIComponent(LMS_LOGIN_URL)}&gateway=true`,
      'x-origin-portal': 'student'
    },
    data: {
      service: LMS_LOGIN_URL,
      access_token: accessToken,
      refresh_token: refreshToken
    }
  });

  let ticketData = ticketRes.data;
  if (typeof ticketData === 'string') {
    try { ticketData = JSON.parse(ticketData); } catch { /* keep raw */ }
  }
  const ticket =
    ticketData?.ticket ||
    ticketData?.serviceResponse?.authenticationSuccess?.ticket ||
    ticketData?.serviceResponse?.ticket;

  if (ticketRes.status >= 400 || !ticket) {
    const reason =
      ticketData?.serviceResponse?.authenticationFailure?.description ||
      ticketData?.error?.[0]?.message ||
      ticketData?.message ||
      `HTTP ${ticketRes.status}`;
    throw new Error(`CAS ticket generation failed: ${reason}`);
  }

  // Seed the initial MoodleSession cookie just like the browser landing does.
  await jarRequest(jar, { method: 'GET', url: LMS_LOGIN_URL });

  // Replay the CAS callback with the ticket and follow until we reach /my/.
  let currentUrl = `${LMS_LOGIN_URL}&ticket=${encodeURIComponent(ticket)}`;
  let authenticated = false;
  for (let hop = 0; hop < 10; hop++) {
    const res = await jarRequest(jar, { method: 'GET', url: currentUrl });
    if (res.status >= 300 && res.status < 400 && res.headers?.location) {
      const nextUrl = new URL(res.headers.location, currentUrl).toString();
      if (new URL(nextUrl).pathname.includes('/my/')) {
        authenticated = true;
        break;
      }
      currentUrl = nextUrl;
      continue;
    }
    const finalPath = new URL(currentUrl).pathname;
    if (!finalPath.includes('/login/')) authenticated = true;
    break;
  }

  const cookies = jar.toPlaywrightCookies();
  const hasMoodleSession = cookies.some(
    c => c.name === 'MoodleSession' && c.domain.includes('lms.miva.university') && c.value
  );
  if (!authenticated || !hasMoodleSession) {
    throw new Error('CAS redirect failed to establish a Moodle session');
  }

  const fullAuthStorage = JSON.stringify({
    state: {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: null,
      isAuthenticated: true,
      isHydrated: true
    },
    version: 0
  });

  return {
    cookies,
    origins: [
      {
        origin: SIS_ORIGIN,
        localStorage: [
          { name: 'chakra-ui-color-mode', value: 'light' },
          { name: 'auth-storage', value: fullAuthStorage }
        ]
      }
    ]
  };
}

/**
 * Fallback used only if the CAS redirect bridge fails. The Chromium instance
 * is shared between logins and stays running (only the per-login context is
 * closed), so subsequent fallbacks do not pay the browser startup cost again.
 */
async function loginWithBrowser(authData) {
  const browserInstance = await getBrowser();
  const context = await browserInstance.newContext();
  const page = await context.newPage();
  const accessToken = authData.data.access_token;
  const refreshToken = authData.data.refresh_token;

  const fullAuthStorage = JSON.stringify({
    state: {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: null,
      isAuthenticated: true,
      isHydrated: true
    },
    version: 0
  });

  try {
    // Speedup: Block all heavy static resources
    await page.route('**/*', route => {
      const type = route.request().resourceType();
      if (['image', 'media', 'font', 'stylesheet'].includes(type)) {
        route.abort();
      } else {
        route.continue();
      }
    });

    // Inject state into SIS frontend
    await page.goto(SIS_ORIGIN, { waitUntil: 'commit' });
    await page.evaluate((val) => {
      localStorage.setItem('auth-storage', val);
    }, fullAuthStorage);

    await page.goto(LMS_LOGIN_URL);
    try {
      await page.waitForURL(url => url.pathname.includes('/my/'), { timeout: 10000 });
    } catch (e) {
      const currentPath = new URL(page.url()).pathname;
      const cookies = await context.cookies();
      if (currentPath.includes('/login/index.php') || currentPath.includes('/cas/') || !cookies.some(c => c.name === 'MoodleSession')) {
        throw new Error('Timeout waiting for Moodle session landing');
      }
    }

    await page.waitForTimeout(1000);

    const storageState = await context.storageState();

    // Ensure SIS localStorage is present even if the page never hydrated.
    const sisOrigin = storageState.origins.find(o => o.origin === SIS_ORIGIN);
    if (sisOrigin) {
      const authItem = sisOrigin.localStorage.find(item => item.name === 'auth-storage');
      if (authItem) authItem.value = fullAuthStorage;
      else sisOrigin.localStorage.push({ name: 'auth-storage', value: fullAuthStorage });
    } else {
      storageState.origins.push({
        origin: SIS_ORIGIN,
        localStorage: [{ name: 'auth-storage', value: fullAuthStorage }]
      });
    }

    return storageState;
  } finally {
    await context.close();
  }
}

/**
 * Establish a session from SIS tokens the student already holds in their browser
 * (localStorage `auth-storage` on sis.miva.university). No password is involved:
 * the same CAS bridge that login() uses is driven purely by the existing tokens.
 */
async function connectWithTokens(accessToken, refreshToken) {
  const storageState = await loginViaHttp({
    data: { access_token: accessToken, refresh_token: refreshToken }
  });
  storageState.mivax = { connect: true, moodleMintedAt: Date.now() };
  const sessionId = crypto.randomUUID();
  saveSession(sessionId, storageState);
  return sessionId;
}

/**
 * Mint a fresh set of Moodle cookies (MoodleSession etc.) for an existing token
 * pair. Used to keep a connected session alive without asking for a password.
 */
async function mintMoodleCookies(accessToken, refreshToken) {
  const storageState = await loginViaHttp({
    data: { access_token: accessToken, refresh_token: refreshToken }
  });
  return storageState.cookies;
}

async function login(username, password) {
  const authData = await fetchLoginTokens(username, password);

  let storageState;
  try {
    storageState = await loginViaHttp(authData);
  } catch (httpError) {
    const disableFallback = ['1', 'true'].includes(
      String(process.env.DISABLE_BROWSER_FALLBACK || '').toLowerCase()
    );
    if (disableFallback) throw httpError;

    try {
      storageState = await loginWithBrowser(authData);
    } catch (browserError) {
      const err = new Error(`${httpError.message}; browser fallback failed: ${browserError.message}`);
      if (httpError.status) err.status = httpError.status;
      throw err;
    }
  }

  const sessionId = crypto.randomUUID();
  saveSession(sessionId, storageState);
  return sessionId;
}

/**
 * Theme returns activitydata as a human string: "4 out of 101 activities completed".
 * Parse it into structured numbers so clients don't have to regex prose.
 */
function parseActivityProgress(label) {
  if (!label || typeof label !== 'string') return null;
  const m = label.match(/(\d+)\s*out of\s*(\d+)/i);
  if (!m) return null;
  const completed = parseInt(m[1], 10);
  const total = parseInt(m[2], 10);
  return {
    completed,
    total,
    percent: total > 0 ? Math.round((completed / total) * 100) : 0,
    label
  };
}

/**
 * Last-access timestamps (user_lastaccess) come from a different function and only
 * exist for courses the student has actually opened. Best-effort: never fail the
 * course list over this.
 */
async function fetchTimeAccess(sesskey, auth) {
  try {
    const ajaxUrl = `https://lms.miva.university/lib/ajax/service.php?sesskey=${sesskey}&info=core_course_get_recent_courses`;
    const payload = [{
      index: 0,
      methodname: 'core_course_get_recent_courses',
      args: { userid: 0, limit: 0, offset: 0 }
    }];
    const { data } = await axios.post(ajaxUrl, payload, auth);
    const first = Array.isArray(data) ? data[0] : data;
    if (!first || first.error || !Array.isArray(first.data)) return {};
    return first.data.reduce((acc, c) => {
      if (c && c.id != null && c.timeaccess) acc[c.id] = c.timeaccess;
      return acc;
    }, {});
  } catch {
    return {};
  }
}

async function fetchOverviewCourses(sessionId, { includeLastAccess = true } = {}) {
  const auth = getAuthHeaders(sessionId);
  if (!auth) throw new Error('Session not found');

  // 1. Fetch page to get sesskey
  const response = await axios.get('https://lms.miva.university/my/courses.php', {
    ...auth,
    maxRedirects: 5,
    validateStatus: (status) => status < 400
  });

  // If redirected to login
  if (response.request.path.includes('login/index.php')) {
    throw new SessionExpiredError();
  }

  const html = response.data;
  const sesskeyMatch = html.match(/"sesskey":"([^"]+)"/);
  if (!sesskeyMatch) throw new SessionExpiredError('Could not find sesskey');
  const sesskey = sesskeyMatch[1];

  // 2. Call AJAX service; start the last-access lookup at the same time (or skip it).
  const ajaxUrl = `https://lms.miva.university/lib/ajax/service.php?sesskey=${sesskey}&info=theme_remui_get_myoverviewcourses`;
  const payload = [{
    index: 0,
    methodname: "theme_remui_get_myoverviewcourses",
    args: {
      offset: 0,
      limit: 0,
      classification: "all",
      sort: "ul.timeaccess desc",
      customfieldname: "",
      customfieldvalue: ""
    }
  }];

  const overviewPromise = axios.post(ajaxUrl, payload, auth);
  const timeaccessPromise = includeLastAccess ? fetchTimeAccess(sesskey, auth) : Promise.resolve({});
  const [{ data: ajaxResponse }, timeaccess] = await Promise.all([overviewPromise, timeaccessPromise]);

  const responseData = ajaxResponse[0];
  if (responseData.error) {
    if (responseData.exception?.errorcode === 'invalidsesskey') {
      throw new SessionExpiredError();
    }
    throw new Error(responseData.exception?.message || 'Moodle AJAX error');
  }

  return {
    courses: responseData.data?.courses || [],
    timeaccess
  };
}

async function fetchCoursesViaAjax(sessionId, { includeLastAccess = true } = {}) {
  const { courses, timeaccess } = await fetchOverviewCourses(sessionId, { includeLastAccess });

  return courses.map(course => {
    const activity = parseActivityProgress(course.activitydata);
    // progress/hasprogress come straight from the theme; null when the course has
    // completion tracking switched off, which is common on older intakes.
    const progressPercent = course.hasprogress && course.progress != null
      ? Number(course.progress)
      : null;

    return {
      id: course.id,
      startdate: course.startdate,
      enddate: course.enddate,
      fullname: course.fullname,
      shortname: course.shortname,
      summary: course.summary,
      activitydata: course.activitydata,
      activity,
      progressPercent,
      hasProgress: !!course.hasprogress,
      instructor: course.instructor || null,
      instructorcount: course.instructorcount ?? null,
      lastAccess: timeaccess[course.id] || null,
      viewurl: course.viewurl,
      courseimage: proxyImg(course.courseimage, sessionId)
    };
  });
}

/**
 * Lightweight completion view: only the per-course numbers, no summaries,
 * proxied images, instructors or last-access lookup.
 */
async function fetchCompletionViaAjax(sessionId) {
  const { courses } = await fetchOverviewCourses(sessionId, { includeLastAccess: false });

  return courses.map(course => {
    const activity = parseActivityProgress(course.activitydata);
    const progressPercent = course.hasprogress && course.progress != null
      ? Number(course.progress)
      : null;

    return {
      id: course.id,
      shortname: course.shortname,
      progressPercent,
      hasProgress: !!course.hasprogress,
      activity: activity
        ? { completed: activity.completed, total: activity.total, percent: activity.percent }
        : null
    };
  });
}

module.exports = {
  login,
  connectWithTokens,
  mintMoodleCookies,
  fetchCoursesViaAjax,
  fetchCompletionViaAjax,
  parseActivityProgress
};
