const { chromium } = require('playwright');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { SESSIONS_DIR } = require('../config');
const { getAuthHeaders, SessionExpiredError } = require('./session_service');
const { proxyImg } = require('../utils/proxy_img');

let browser;

async function getBrowser() {
  if (!browser) {
    browser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage'
      ]
    });
  }
  return browser;
}

async function login(username, password) {
  const browser = await getBrowser();
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // 1. Fetch JWT tokens FAST via API
    const response = await fetch('https://sis-be.miva.university/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/plain, */*',
        'Origin': 'https://sis.miva.university',
        'Referer': 'https://sis.miva.university/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0',
        'x-origin-portal': 'student'
      },
      body: JSON.stringify({ email: username, password: password })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(`Login failed: ${response.status}`);

    // Speedup: Block all heavy static resources
    await page.route('**/*', route => {
      const type = route.request().resourceType();
      if (['image', 'media', 'font', 'stylesheet'].includes(type) && !route.request().url().includes('miva')) {
        route.abort();
      } else {
        route.continue();
      }
    });

    // 2. Inject state into SIS frontend
    await page.goto('https://sis.miva.university', { waitUntil: 'commit' });
    
    const fullAuthStorage = JSON.stringify({
      state: {
        access_token: data.data.access_token,
        refresh_token: data.data.refresh_token,
        user: null, 
        isAuthenticated: true,
        isHydrated: true
      },
      version: 0
    });

    await page.evaluate((val) => {
      localStorage.setItem('auth-storage', val);
    }, fullAuthStorage);

    // 3. Navigate directly to CAS and wait for the landing!
    const sessionId = crypto.randomUUID();
    const sessionPath = path.join(SESSIONS_DIR, `${sessionId}.json`);
    
    await page.goto('https://lms.miva.university/login/index.php?authCASattras=CASattras');
    
    try {
        // Wait for the URL to change to the Moodle dashboard
        await page.waitForURL(url => url.pathname.includes('/my/'), { timeout: 10000 });
    } catch (e) {
        const cookies = await context.cookies();
        if (!cookies.some(c => c.name === 'MoodleSession')) {
            throw new Error('Timeout waiting for Moodle session landing');
        }
    }
    
    await page.waitForTimeout(1000);

    // Grab the final state naturally
    const storageState = await context.storageState();
    
    // Ensure SIS localStorage is fully reconstructed
    const sisOrigin = storageState.origins.find(o => o.origin === 'https://sis.miva.university');
    if (sisOrigin) {
        const authItem = sisOrigin.localStorage.find(item => item.name === 'auth-storage');
        if (authItem) authItem.value = fullAuthStorage;
        else sisOrigin.localStorage.push({ name: 'auth-storage', value: fullAuthStorage });
    } else {
        storageState.origins.push({
            origin: 'https://sis.miva.university',
            localStorage: [{ name: 'auth-storage', value: fullAuthStorage }]
        });
    }

    fs.writeFileSync(sessionPath, JSON.stringify(storageState));
    
    return sessionId;
  } finally {
    await context.close();
  }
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

async function fetchCoursesViaAjax(sessionId) {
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

  // 2. Call AJAX service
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

  const { data: ajaxResponse } = await axios.post(ajaxUrl, payload, auth);
  const responseData = ajaxResponse[0];
  if (responseData.error) {
    if (responseData.exception?.errorcode === 'invalidsesskey') {
      throw new SessionExpiredError();
    }
    throw new Error(responseData.exception?.message || 'Moodle AJAX error');
  }

  const timeaccess = await fetchTimeAccess(sesskey, auth);

  return (responseData.data?.courses || []).map(course => {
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

module.exports = {
  login,
  fetchCoursesViaAjax,
  parseActivityProgress
};

