const { SessionExpiredError, deleteSession, readSession } = require('../services/session_service');

function handleRouteError(err, sessionId, res) {
  if (err instanceof SessionExpiredError) {
    // Connected sessions (POST /connect) carry a refresh token, so keep them
    // around for automatic recovery instead of deleting them on the first 401.
    const session = sessionId ? readSession(sessionId) : null;
    const reconnectable = !!(session && session.mivax && session.mivax.connect === true);
    if (!reconnectable) deleteSession(sessionId);
    return res.status(401).json({ error: 'Session expired', reconnect: reconnectable });
  }
  res.status(500).json({ error: err.message });
}

module.exports = {
  handleRouteError
};
