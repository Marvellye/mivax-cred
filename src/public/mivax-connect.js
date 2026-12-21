/**
 * MivaX Connect — drop-in one-click auth for front-end apps.
 *
 *   <script src="https://mivax.marvelly.com.ng/connect/mivax-connect.js"></script>
 *   const sessionId = await MivaXConnect.connect();
 *
 * Opens the MivaX connect popup, which sends the student through Miva's own SIS
 * login (one click if already signed in), then resolves with a MivaX sessionId.
 * No password ever touches your app or the MivaX API.
 *
 * Options:
 *   apiBase {string} default 'https://mivax.marvelly.com.ng' (use your own origin if same-site)
 *
 * Notes for app authors:
 *   - The origin of the page calling connect() must be listed in the API's
 *     CONNECT_ALLOWED_ORIGINS env var (comma separated), unless your app runs
 *     on the same origin as the MivaX API.
 *   - Store the sessionId (e.g. localStorage) and reuse it. When an API call
 *     answers 401 with { reconnect: true }, call MivaXConnect.connect() again.
 *   - Apps hosted on the same origin as the API get the session mirrored into
 *     localStorage.mivax_session and a window 'message' event
 *     { type: 'MIVAX_SESSION', sessionId }.
 */
(function (global) {
  'use strict';

  function connect(options) {
    var opts = options || {};
    var apiBase = String(opts.apiBase || 'https://mivax.marvelly.com.ng').replace(/\/+$/, '');
    var origin = global.location.origin;

    return new Promise(function (resolve, reject) {
      var popup = global.open(
        apiBase + '/connect?origin=' + encodeURIComponent(origin) + '&autostart=1',
        'mivax-connect',
        'width=520,height=680,menubar=no,toolbar=no,location=yes,resizable=yes,scrollbars=yes'
      );

      if (!popup) {
        reject(new Error('Popup blocked. Allow popups for this site and click Connect again.'));
        return;
      }

      var poll = null;
      var timeout = null;
      var settled = false;

      function cleanup() {
        if (settled) return;
        settled = true;
        global.removeEventListener('message', onMessage);
        if (poll) clearInterval(poll);
        if (timeout) clearTimeout(timeout);
      }

      function finish(fn, value) {
        cleanup();
        try { popup.close(); } catch (e) { /* ignore */ }
        fn(value);
      }

      function onMessage(event) {
        if (event.origin !== apiBase) return;
        var data = event.data || {};
        if (data.type === 'MIVAX_SESSION' && typeof data.sessionId === 'string') {
          finish(resolve, data.sessionId);
        } else if (data.type === 'MIVAX_CONNECT_ERROR') {
          finish(reject, new Error(data.error || 'MivaX connect failed'));
        }
      }

      global.addEventListener('message', onMessage);

      // The student closed the popup or it navigated away unexpectedly.
      poll = setInterval(function () {
        var closed = false;
        try { closed = popup.closed; } catch (e) { closed = true; }
        if (closed && !settled) finish(reject, new Error('Connect window closed before finishing.'));
      }, 600);

      // Generous ceiling: the student may have to type their SIS password.
      timeout = setTimeout(function () {
        if (!settled) finish(reject, new Error('Connect timed out. Try again.'));
      }, 10 * 60 * 1000);
    });
  }

  var api = { connect: connect, version: '1.0.0' };
  global.MivaXConnect = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
