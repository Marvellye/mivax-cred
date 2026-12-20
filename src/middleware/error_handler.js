const { SessionExpiredError, deleteSession } = require('../services/session_service');

function handleRouteError(err, sessionId, res) {
  if (err instanceof SessionExpiredError) {
    deleteSession(sessionId);
    return res.status(401).json({ error: 'Session expired' });
  }
  res.status(500).json({ error: err.message });
}

module.exports = {
  handleRouteError
};
