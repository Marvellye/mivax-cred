const fs = require('fs');
const path = require('path');
const { SESSIONS_DIR } = require('../config');

const SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;

class SessionExpiredError extends Error {
  constructor(message = 'Session expired') {
    super(message);
    this.name = 'SessionExpiredError';
    this.status = 401;
  }
}

function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId);
}

function getSessionPath(sessionId) {
  if (!isValidSessionId(sessionId)) return null;
  return path.join(SESSIONS_DIR, `${sessionId}.json`);
}

function saveSession(sessionId, storageState) {
  const sessionPath = getSessionPath(sessionId);
  if (!sessionPath) throw new Error('Invalid session id');
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  fs.writeFileSync(sessionPath, JSON.stringify(storageState));
  return sessionId;
}

function deleteSession(sessionId) {
  const sessionPath = getSessionPath(sessionId);
  if (!sessionPath || !fs.existsSync(sessionPath)) return false;
  fs.unlinkSync(sessionPath);
  return true;
}

function readSession(sessionId) {
  const sessionPath = getSessionPath(sessionId);
  if (!sessionPath || !fs.existsSync(sessionPath)) return null;
  return JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
}

function getAuthHeaders(sessionId) {
  const storage = readSession(sessionId);
  if (!storage) return null;

  const cookieStr = storage.cookies
    .filter(c => c.domain.includes('miva.university'))
    .map(c => `${c.name}=${c.value}`)
    .join('; ');

  return {
    headers: {
      'Cookie': cookieStr,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
  };
}

function getSISAuthHeaders(sessionId) {
  const storage = readSession(sessionId);
  if (!storage) return null;

  // Fallback to empty origins if not available
  const origins = storage.origins || [];
  const sisOrigin = origins.find(o => o.origin === 'https://sis.miva.university') || {};
  const localStorage = sisOrigin.localStorage || [];
  
  const authStorage = localStorage.find(item => item.name === 'auth-storage');
  if (!authStorage) {
      // Sometimes it might be under the main origin login
      // But based on the user request, it's explicitly in sis.miva.university
      return null;
  }

  try {
    const authData = JSON.parse(authStorage.value);
    const token = authData.state?.access_token;

    if (!token) return null;

    return {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-origin-portal': 'student',
        'dnt': '1'
      }
    };
  } catch (e) {
    return null;
  }
}

module.exports = {
  SessionExpiredError,
  isValidSessionId,
  getSessionPath,
  saveSession,
  deleteSession,
  readSession,
  getAuthHeaders,
  getSISAuthHeaders
};
