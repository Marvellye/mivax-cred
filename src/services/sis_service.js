const axios = require('axios');
const { SIS_BASE_URL } = require('../config');
const { getSISAuthHeaders, SessionExpiredError } = require('./session_service');

/**
 * Thin SIS readers shared by the wrapped aggregator.
 * Mirrors the endpoints student_controller already calls, without touching it.
 */
async function sisGet(sessionId, path) {
  const sisAuth = getSISAuthHeaders(sessionId);
  if (!sisAuth) {
    const err = new Error('SIS session not found or token missing');
    err.status = 401;
    throw err;
  }
  try {
    const { data } = await axios.get(`${SIS_BASE_URL}${path}`, { headers: sisAuth.headers });
    return data;
  } catch (error) {
    if (error.response?.status === 401) throw new SessionExpiredError();
    throw error;
  }
}

async function getDashboard(sessionId) {
  const root = await sisGet(sessionId, '/student/dashboard');
  return root && root.status === 'OK' && root.data ? root.data : root;
}

async function getMe(sessionId) {
  const root = await sisGet(sessionId, '/auth/me');
  return root && root.data ? root.data : root;
}

async function getPayments(sessionId, page = 1, perPage = 50) {
  const root = await sisGet(sessionId, `/student/users/record?page=${page}&perPage=${perPage}`);
  return root && root.data ? root.data : root;
}

async function getNotifications(sessionId, page = 1, perPage = 50) {
  const root = await sisGet(sessionId, `/student/notifications?page=${page}&perPage=${perPage}`);
  return root && root.data ? root.data : root;
}

module.exports = { sisGet, getDashboard, getMe, getPayments, getNotifications };
