// AI provider adapters. Each adapter exposes the same small interface so the
// agent loop doesn't care which API it talks to:
//
//   start(system, history)            -> state      (history: [{role:'user'|'assistant', text}])
//   call(state, tools, opts)          -> { text, toolCalls:[{id,name,input}], raw }
//   addToolResults(state, res, results[{id, content}])
//
// Tools are given in a neutral shape: { name, description, parameters (JSON Schema) }.
// No SDKs: plain fetch, so the app has zero dependencies.

const DEFAULT_MAX_TOKENS = 4096;

async function postJSON(url, headers, body, signal) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(`Could not reach ${new URL(url).host}: ${e.cause?.message || e.message}`);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || text.slice(0, 300);
    throw new Error(`${res.status} from ${new URL(url).host}: ${msg}`);
  }
  return data;
}

const withTools = list => (list.length ? { tools: list } : {});

// ---------------------------------------------------------------- Anthropic
function anthropic({ apiKey, model, baseUrl, webSearch }) {
  const url = (baseUrl || 'https://api.anthropic.com') + '/v1/messages';
  const request = (state, tools, opts) => postJSON(url, {
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  }, {
    model,
    max_tokens: opts.maxTokens || DEFAULT_MAX_TOKENS,
    // Cache the (large, stable) system prompt across the tool-use steps of a turn.
    system: [{ type: 'text', text: state.system, cache_control: { type: 'ephemeral' } }],
    messages: state.messages,
    ...withTools([
      ...tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      // Server-side web search: runs on Anthropic's side, results come back inline.
      ...(webSearch ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] : []),
    ]),
  }, opts.signal);
  return {
    name: 'anthropic',
    model,
    webSearch,
    start(system, history) {
      return { system, messages: history.map(m => ({ role: m.role, content: m.text })) };
    },
    async call(state, tools, opts = {}) {
      let data = await request(state, tools, opts);
      const blocks = [...(data.content || [])];
      // A long server-side search can pause the turn; send it back to continue.
      for (let i = 0; data.stop_reason === 'pause_turn' && i < 3; i++) {
        state.messages.push({ role: 'assistant', content: data.content });
        data = await request(state, tools, opts);
        state.messages.pop();
        blocks.push(...(data.content || []));
      }
      return {
        text: blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim(),
        toolCalls: blocks.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input || {} })),
        searches: blocks.filter(b => b.type === 'server_tool_use' && b.name === 'web_search').map(b => b.input?.query).filter(Boolean),
        truncated: data.stop_reason === 'max_tokens',
        raw: blocks,
      };
    },
    addToolResults(state, res, results) {
      state.messages.push({ role: 'assistant', content: res.raw });
      state.messages.push({
        role: 'user',
        content: results.map(r => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })),
      });
    },
  };
}

// ----------------------------------------------- OpenAI-compatible (OpenAI, OpenRouter, Ollama, …)
function openaiCompatible({ apiKey, model, baseUrl }) {
  const url = (baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions';
  const officialOpenAI = new URL(url).host === 'api.openai.com';
  return {
    name: 'openai',
    model,
    start(system, history) {
      return { messages: [{ role: 'system', content: system }, ...history.map(m => ({ role: m.role, content: m.text }))] };
    },
    async call(state, tools, opts = {}) {
      const data = await postJSON(url, apiKey ? { authorization: `Bearer ${apiKey}` } : {}, {
        model,
        // OpenAI's own API wants max_completion_tokens (newer models reject max_tokens);
        // most compatible servers (Ollama, OpenRouter, …) still expect max_tokens.
        [officialOpenAI ? 'max_completion_tokens' : 'max_tokens']: opts.maxTokens || DEFAULT_MAX_TOKENS,
        messages: state.messages,
        ...(tools.length ? {
          tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
        } : {}),
      }, opts.signal);
      const choice = data.choices?.[0] || {};
      const msg = choice.message || {};
      return {
        text: (msg.content || '').trim(),
        toolCalls: (msg.tool_calls || []).map(tc => {
          let input = {};
          try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { /* leave empty */ }
          return { id: tc.id, name: tc.function?.name, input };
        }),
        truncated: choice.finish_reason === 'length',
        raw: msg,
      };
    },
    addToolResults(state, res, results) {
      state.messages.push(res.raw);
      for (const r of results) state.messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
    },
  };
}

// -------------------------------------------------------------------- Mock
// Offline provider for demos and tests. Understands a few phrases:
//   "ask <role> ..."   -> calls ask_colleague
//   "remember ..."     -> calls log_decision
//   "hand off to <role> ..." -> calls handoff
function mock({ model }) {
  let n = 0;
  return {
    name: 'mock',
    model: model || 'mock-1',
    start(system, history) {
      const who = (system.match(/You are (?:the )?\*\*(.+?)\*\*/) || [])[1] || 'Agent';
      history = history.map(m => ({ ...m, text: m.text.replace(/^Question from your colleague [^:]+:\s*/, '') }));
      return { who, consulted: system.includes('BEING CONSULTED'), messages: history.map(m => ({ ...m })), toolRounds: 0 };
    },
    async call(state, tools) {
      await new Promise(r => setTimeout(r, state.consulted ? 700 : 300)); // feel like a real API
      const last = [...state.messages].reverse().find(m => m.role === 'user')?.text || '';
      const has = name => tools.some(t => t.name === name);
      if (state.toolRounds === 0) {
        let m;
        if (has('ask_colleague') && (m = last.match(/(?:\bask (?:the )?|@)([a-z-]+)\b[:,]?\s*([\s\S]*)/i))) {
          return { text: 'Let me check with a colleague.', toolCalls: [{ id: `t${++n}`, name: 'ask_colleague', input: { role: m[1].toLowerCase(), question: m[2] || last } }] };
        }
        if (has('handoff') && (m = last.match(/hand ?off to ([a-z-]+)[:,]?\s*(.*)/i))) {
          return { text: '', toolCalls: [{ id: `t${++n}`, name: 'handoff', input: { role: m[1].toLowerCase(), task: m[2] || last } }] };
        }
        if (has('log_decision') && (m = last.match(/\bremember\b[:,]?\s*(.*)/i))) {
          return { text: '', toolCalls: [{ id: `t${++n}`, name: 'log_decision', input: { decision: m[1] } }] };
        }
      }
      const toolNote = state.lastResults ? `\n\nTool results:\n${state.lastResults.map(r => '> ' + r.content.replace(/\n/g, '\n> ')).join('\n')}` : '';
      const text = state.consulted
        ? `${state.who} here. My short opinion on "${last.slice(0, 80)}": looks fine with caveats (mock answer).`
        : `**${state.who}** (mock) received: "${last.slice(0, 120)}"${toolNote}`;
      return { text, toolCalls: [] };
    },
    addToolResults(state, res, results) {
      state.toolRounds++;
      state.lastResults = results;
    },
  };
}

function createProvider(env = process.env) {
  const kind = (env.CREW_PROVIDER || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : 'mock')).toLowerCase();
  if (kind === 'anthropic') {
    return {
      ...anthropic({
        apiKey: env.ANTHROPIC_API_KEY, model: env.CREW_MODEL || 'claude-sonnet-5-5', baseUrl: env.CREW_BASE_URL,
        webSearch: !/^(0|false|off|no)$/i.test(env.CREW_WEB_SEARCH || ''),
      }),
      configured: Boolean(env.ANTHROPIC_API_KEY),
      missing: 'ANTHROPIC_API_KEY',
    };
  }
  if (kind === 'openai') {
    const local = Boolean(env.CREW_BASE_URL && /localhost|127\.0\.0\.1/.test(env.CREW_BASE_URL));
    return {
      ...openaiCompatible({ apiKey: env.OPENAI_API_KEY, model: env.CREW_MODEL || 'gpt-4o-mini', baseUrl: env.CREW_BASE_URL }),
      configured: Boolean(env.OPENAI_API_KEY) || local,
      missing: 'OPENAI_API_KEY',
    };
  }
  if (kind === 'mock') return { ...mock({ model: env.CREW_MODEL }), configured: true };
  throw new Error(`Unknown CREW_PROVIDER "${kind}". Use anthropic, openai or mock.`);
}

module.exports = { createProvider };
