# Architecture

```
 browser (app/public)                 server (app/server.js, Node, no deps)
 ┌──────────────────────┐   HTTP/SSE  ┌──────────────────────────────────────────┐
 │ sidebar of roles     │ ──────────► │ /api/chat/:role  → Crew.chat()           │
 │ chat + consult cards │ ◄── events ─│   loop: provider.call → run tools → …    │
 │ brain editor         │             │ /api/brain/*     → Brain (files)         │
 └──────────────────────┘             └───────┬───────────────────┬──────────────┘
                                              │                   │
                             app/providers.js │                   │ app/brain.js
                  Anthropic / OpenAI-compatible / mock      ~/.solo-crew/*.md
```

## Two engines

| Engine | When | Can do |
|---|---|---|
| **agent** (`app/engine-agent.js`) | default with Claude | Runs each specialist on the Claude Agent SDK: linked folders, commands, MCP integrations, web, sessions that resume |
| **api** (`app/agents.js` `Crew`) | `CREW_PROVIDER=openai` / demo | Plain chat with tool calling: brain, consults, handoffs only |

In the agent engine every tool call goes through `app/gate.js` from a PreToolUse hook, and approvals stream to the browser as `approval_request` events (`app/approvals.js`). Credentials live in `app/config.js`'s private file. See [SECURITY.md](../SECURITY.md).

## Pieces

| File | Responsibility |
|---|---|
| `agents/<role>.md` | Role prompts. Shared by the web app and the Claude Code installer. |
| `app/engine-agent.js` | Agent SDK engine: per-role tools, MCP connections, consults, session resume. |
| `app/gate.js` | Security policy: allow / deny / ask for every tool call. |
| `app/config.js` | Private config (0600): integration keys, per-role folder and command access, standing approvals. |
| `app/approvals.js` | Pending approval requests answered from the UI. |
| `app/vercel-tools.js` | Read-only Vercel tools over the REST API. |
| `app/agents.js` | Role loading, prompts, brain tools, plain chat engine. |
| `app/providers.js` | Small adapters with one interface: `start`, `call`, `addToolResults`. Adding a provider is about 50 lines. |
| `app/brain.js` | Reads and writes the brain folder. Path-traversal safe, atomic writes, seeds templates without overwriting. |
| `app/server.js` | Static files, JSON API, server-sent events for progress. Binds to localhost. |
| `templates/company/` | Empty brain skeleton copied on first run. |
| `install.sh`, `commands/` | Claude Code mode (subagents + slash commands using the same brain). |

## The agent loop

1. Load the role's conversation (last 30 messages) and add the founder's message.
2. System prompt = role prompt + team protocol + colleague list + brain snapshot (`company.md`, own notes, own inbox, recent decisions; the Chief of Staff also gets all open inbox items).
3. Call the model with tools. For each tool call (run in parallel), execute it and stream an event to the UI (`consult_start/end`, `handoff`, `memory`, `search`).
4. Repeat until the model answers without tool calls (max 8 steps).
5. Save the exchange, with its events, to `conversations/<role>.json`.

**Consults** run the colleague's own loop with a "you are being consulted" prompt and only `read_brain_file`. There are no nested consults, so cost and latency stay bounded. The Q&A is also appended to the colleague's conversation, so it remembers what it advised.

## Why files instead of a database or vector store

- **Inspectable**: you can open, fix or delete anything an agent "remembered".
- **Versionable**: `git init` the brain and you get history for free.
- **Portable**: the same brain works in the web app, Claude Code, or any tool that reads markdown.
- **Small on purpose**: a solo company's durable context fits in a few thousand lines. Curated notes beat retrieval over chat logs.

## Memory rules (why it doesn't rot)

1. Save only what the founder stated or approved, not the agent's own unaccepted ideas.
2. Notes are rewritten and condensed, not appended forever (target under 150 lines per role).
3. Cross-role decisions go to one log, so roles don't silently contradict each other.
4. No secrets or end-user personal data.
5. Tools refuse to overwrite a file with (nearly) empty content.
