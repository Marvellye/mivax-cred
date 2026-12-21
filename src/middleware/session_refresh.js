const { isValidSessionId } = require('../services/session_service');
const connectService = require('../services/connect_service');

/**
 * Route-level middleware for routes that carry a :sessionId. For sessions created
 * through POST /connect it refreshes the SIS access token and re-mints the Moodle
 * cookies when they are getting stale, so the student never has to re-enter a
 * password. It is a no-op for password sessions and for unknown ids.
 */
module.exports = function sessionRefresh(req, res, next) {
  const sessionId = req.params?.sessionId || req.query?.sessionId || req.body?.sessionId;
  if (!sessionId || !isValidSessionId(sessionId)) return next();

  connectService
    .ensureFreshSession(sessionId)
    .catch(() => {})
    .finally(() => next());
};
