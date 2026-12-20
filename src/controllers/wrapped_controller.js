const { buildWrapped } = require('../services/wrapped_service');
const { handleRouteError } = require('../middleware/error_handler');

const getWrapped = async (req, res) => {
  const { sessionId } = req.params;
  const { year, lms } = req.query;
  try {
    const data = await buildWrapped(sessionId, {
      year,
      includeLms: lms !== 'false'
    });
    res.json(data);
  } catch (err) {
    handleRouteError(err, sessionId, res);
  }
};

module.exports = { getWrapped };
