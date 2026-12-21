const crawlerService = require('../services/crawler_service');
const sessionService = require('../services/session_service');
const connectService = require('../services/connect_service');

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

/**
 * POST /connect — create a session from the SIS tokens a student already has in
 * their browser (`auth-storage`). No password is collected or stored.
 * Body: { access_token, refresh_token } or { authStorage: "<raw value>" }.
 */
const connect = async (req, res) => {
  try {
    const result = await connectService.connect(req.body || {});
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};

/** POST /connect/refresh/:sessionId — force-refresh a connected session. */
const refreshConnectedSession = async (req, res) => {
  try {
    const result = await connectService.refreshSession(req.params.sessionId);
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};

/**
 * GET /connect/cas?ticket=ST-... — CAS redirect target for the one-click flow.
 * Exchanges the ticket for SIS tokens, creates a session, and sends the browser
 * back to /connect?session=<id> (which displays and stores it).
 */
const casConnect = async (req, res) => {
  const ticket = req.query.ticket || req.query.ST;
  const fail = (status, message) => {
    const text = String(message || 'Could not complete the connect.');
    const jsText = JSON.stringify(text).replace(/</g, '\\u003c');
    res.status(status).type('html').send(
      '<!doctype html><html><head><meta charset="utf-8"><title>Connect failed</title>' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>body{font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;background:#0e1116;color:#e6edf3;max-width:560px;margin:60px auto;padding:0 20px}a{color:#4f8cff}</style></head><body>' +
      `<h2>Connect failed</h2><p>${text.replace(/[<>&]/g, '')}</p><p><a href="/connect">Back to Connect</a></p>` +
      `<script>try{if(window.opener){window.opener.postMessage({type:'MIVAX_CONNECT_ERROR',error:${jsText}},'*');}}catch(e){}</script>` +
      '</body></html>'
    );
  };

  if (!ticket) return fail(400, 'No CAS ticket was provided.');

  try {
    const service = `https://lms.miva.university@${req.get('host')}/connect/cas`;
    const { sessionId } = await connectService.connectFromTicket({ ticket: String(ticket), service });
    res.redirect(302, '/connect?session=' + encodeURIComponent(sessionId));
  } catch (error) {
    fail(error.status || 401, error.message || 'Could not complete the connect.');
  }
};

module.exports = {
  login,
  connect,
  casConnect,
  refreshConnectedSession,
  deleteMySession
};
