// A scriptable fake of the Anthropic Messages API (JSON + streaming SSE).
// Used by the integration test to drive the real Claude Agent SDK offline.
//
// script(body) -> { content: [...blocks], stop_reason } decides each reply.
const http = require('http');

function sse(res, msg) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  send('message_start', { message: { id: msg.id, type: 'message', role: 'assistant', model: msg.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
  msg.content.forEach((b, index) => {
    if (b.type === 'text') {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } });
      send('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
    } else if (b.type === 'tool_use') {
      send('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    send('content_block_stop', { index });
  });
  send('message_delta', { delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
  send('message_stop', {});
  res.end();
}

function startFake(script, port = 0) {
  const log = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      let b = {};
      try { b = JSON.parse(body || '{}'); } catch { /* ignore */ }
      log.push({ url: req.url, body: b });
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(req.url.includes('count_tokens') ? { input_tokens: 10 } : {}));
      }
      const { delayMs = 0, ...out } = script(b) || { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' };
      const msg = { id: `msg_${++n}`, model: b.model || 'fake', ...out };
      setTimeout(() => {
        if (res.destroyed) return;
        if (b.stream) return sse(res, msg);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'message', role: 'assistant', usage: { input_tokens: 10, output_tokens: 5 }, stop_sequence: null, ...msg }));
      }, delayMs);
    });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ server, log, url: `http://127.0.0.1:${server.address().port}` })));
}

// Helpers for scripts
const lastUser = b => [...(b.messages || [])].reverse().find(m => m.role === 'user');
const textOf = m => (typeof m?.content === 'string' ? m.content : (m?.content || []).map(c => c.text || (typeof c.content === 'string' ? c.content : JSON.stringify(c.content || ''))).join('\n'));
const systemText = b => (Array.isArray(b.system) ? b.system.map(s => s.text).join('\n') : String(b.system || ''));
const toolNames = b => (b.tools || []).map(t => t.name);

module.exports = { startFake, lastUser, textOf, systemText, toolNames };
