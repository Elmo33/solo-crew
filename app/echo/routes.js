// Echo API, mounted in server.js with one line. Every route is the founder's
// UI (same-origin + session token are checked before this runs). No route
// can reach Approvals: Echo never answers approval cards.
//
//   GET  /api/echo                         everything Settings → Echo needs
//   PUT  /api/echo/settings                { enabled?, roles?: {role: bool|null}, notify?, paused? }
//   PUT  /api/echo/personality             { description, rules[] }   (private.md filtered)
//   POST /api/echo/personality/import      { markdown }  -> draft (not saved)
//   POST /api/echo/personality/generate    -> draft from your own messages (not saved)
//   POST /api/echo/style/refresh           learn from your messages now
//   POST /api/echo/style/undo              { version }
//   POST /api/echo/style/redo              { version }   (takes back an undo)
//   GET  /api/echo/needs-you
//   POST /api/echo/needs-you/:id/done
//   POST /api/echo/disagree                { id, founderVerdict, note? }
//   POST /api/echo/ask                     { role, thread? }  on-demand review of the last reply
const { ECHO_NAME, ECHO_VERDICTS } = require('../decision-log');

async function echoRoutes(req, res, p, { echo, send, readBody, brain, roles }) {
  if (!p.startsWith('/api/echo')) return false;
  if (!echo) return send(res, 400, { error: `${ECHO_NAME} needs the Claude engine` }), true;
  const body = req.method === 'GET' ? {} : await readBody(req);
  const ok = (data, status = 200) => (send(res, status, data), true);
  const fail = (e, status = 400) => ok({ error: e.message || String(e) }, status);
  let m;
  try {
    if (p === '/api/echo' && req.method === 'GET') return ok(echo.summary());
    if (p === '/api/echo/settings' && req.method === 'PUT') {
      try { echo.store.updateSettings(body); } catch (e) { return fail(e, e.code === 'EMPTY_PERSONALITY' ? 409 : 400); }
      return ok(echo.summary());
    }
    if (p === '/api/echo/personality' && req.method === 'PUT') {
      const saved = echo.store.savePersonality({ description: body.description, rules: body.rules });
      return ok({ ...echo.summary(), dropped: saved.dropped });
    }
    if (p === '/api/echo/personality/import' && req.method === 'POST') return ok(echo.store.parseMarkdown(body.markdown));
    if (p === '/api/echo/personality/generate' && req.method === 'POST') return ok(await echo.generatePersonality());
    if (p === '/api/echo/style/refresh' && req.method === 'POST') { await echo.refreshStyle(); return ok(echo.summary()); }
    if (p === '/api/echo/style/undo' && req.method === 'POST') { echo.store.undoStyle(body.version); return ok(echo.summary()); }
    if (p === '/api/echo/style/redo' && req.method === 'POST') { echo.store.redoStyle(body.version); return ok(echo.summary()); }
    if (p === '/api/echo/needs-you' && req.method === 'GET') return ok(echo.store.needsYou());
    if ((m = p.match(/^\/api\/echo\/needs-you\/([A-Za-z0-9_-]+)\/done$/)) && req.method === 'POST') {
      return echo.store.resolve(m[1]) ? ok({ needsYou: echo.store.needsYou() }) : fail(new Error('unknown item'), 404);
    }
    if (p === '/api/echo/disagree' && req.method === 'POST') {
      if (!ECHO_VERDICTS.includes(body.founderVerdict)) return fail(new Error(`founderVerdict must be one of ${ECHO_VERDICTS.join(', ')}`));
      return ok({ agreement: echo.disagree({ id: String(body.id || ''), founderVerdict: body.founderVerdict, note: body.note }) });
    }
    if (p === '/api/echo/ask' && req.method === 'POST') {
      const role = String(body.role || '');
      if (!roles[role]) return fail(new Error('unknown role'), 404);
      const thread = String(body.thread || 'main');
      brain.convPath(role, thread); // validates the id
      const msgs = brain.loadConversation(role, thread).messages || [];
      const i = msgs.findLastIndex(x => x.role === 'assistant');
      if (i < 0) return fail(new Error('No reply to review in this chat yet'));
      const asked = msgs.slice(0, i).findLast(x => x.role === 'user');
      return ok(await echo.review({ role, thread, userText: asked?.text || '', reply: msgs[i].text, onDemand: true }));
    }
    return fail(new Error(`unknown ${ECHO_NAME} route`), 404);
  } catch (e) { return fail(e); }
}

module.exports = { echoRoutes };
