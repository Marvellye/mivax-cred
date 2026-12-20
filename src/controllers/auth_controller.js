const crawlerService = require('../services/crawler_service');
const sessionService = require('../services/session_service');

function resolveSessionId(req) {
  return (
    req.params?.sessionId ||
    req.body?.sessionId ||
    req.body?.session_id ||
    req.query?.sessionId ||
    req.query?.session_id ||
    req.body?.id
  );
}

const deleteMySession = (req, res) => {
  const sessionId = resolveSessionId(req);
  if (!sessionId || !sessionService.isValidSessionId(sessionId)) {
    return res.status(400).json({ error: 'A valid sessionId is required' });
  }
  const deleted = sessionService.deleteSession(sessionId);
  if (!deleted) return res.status(404).json({ error: 'Session not found' });
  return res.json({ deleted: true, sessionId });
};

const login = async (req, res) => {
  const body = req.body || {};
  const { email, password } = body;

  // Allow POST /login with { sessionId } / { action: "delete" } too.
  if (
    body.action === 'delete' ||
    body.deleteSession === true ||
    (body.sessionId && !email && !password)
  ) {
    return deleteMySession(req, res);
  }

  try {
    const sessionId = await crawlerService.login(email, password);
    res.json({ sessionId });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};

module.exports = {
  login,
  deleteMySession
};
