const path = require('path');

const DEFAULT_ORIGIN = 'https://mivax.marvelly.com.ng';
const allowedOrigins = (process.env.CONNECT_ALLOWED_ORIGINS || '')
  .split(',')
  .map(o => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

module.exports = {
  PORT: process.env.PORT || 3000,
  BASE_URL: process.env.BASE_URL || 'https://mivax.marvelly.com.ng/', // fallback for current logic
  SIS_BASE_URL: 'https://sis-be.miva.university',
  SESSIONS_DIR: path.join(__dirname, '../../sessions'),
  ANALYTICS_DIR: path.join(__dirname, '../../analytics_logs'),
  DEFAULT_ORIGIN,
  // Front-end origins allowed to receive a sessionId from the connect popup
  // (window.opener.postMessage). Same-origin apps never need to be listed.
  CONNECT_ALLOWED_ORIGINS: allowedOrigins,
};
