# Security model

solo-crew gives AI agents access to your code, your cloud accounts and your computer. This page explains exactly what they can and can't do, and why.

## Short version

- **Nothing is allowed by default.** Every tool call an agent makes goes through one gate ([`app/gate.js`](app/gate.js)). The gate explicitly allows or denies it, or asks you. Unknown tools are denied.
- **You approve changes.** Editing files, running commands, changing things in GitHub, Neon or another service, and opening a new website all show you an approval card first. Commands are approved one at a time, every time.
- **Secrets stay out of the AI.** Integration keys live in a private file on your computer and are only used to open the connection. The agent process doesn't get them, and neither do the commands it runs. `.env` and credential files are blocked even inside linked folders.
- **Local only.** The app listens on `127.0.0.1`, checks the `Host` and `Origin` headers, and requires a per-launch session token on every API call.

## What each specialist can reach

| Thing | Default | How to change it |
|---|---|---|
| Company brain (`~/.solo-crew`) | read; change only through the memory tools | n/a |
| Own scratch folder (`~/.solo-crew/files/<role>`) | read and write, no approval | n/a |
| Your project folders | **none** | Integrations & access → link a folder, optionally "can edit" |
| Editing files in a linked folder | asks every time | "Always let this role edit files in X" on the approval card |
| Shell commands | **off** | Turn on per role. Each command still needs approval, and there's no "always" option. |
| GitHub, Neon, Vercel, Metricool, Resend, custom MCP | **none** | Add the connection and tick which specialists may use it |
| Reading from an integration | allowed for the roles you ticked | n/a |
| Writing to an integration (create PR, run SQL, schedule a post, send an email, …) | asks | Read-only mode makes the service itself refuse writes (recommended) |
| Web search | allowed | n/a |
| Opening a web page | asks once per site | "Always allow this role to open X" |
| Local or private-network addresses (`localhost`, `192.168.*`, cloud metadata) | **always blocked** for web fetches | n/a |
| Any other tool (sub-agents, notebooks, …) | **blocked** | n/a |

**Consulted colleagues** ("ask the lawyer") are read-only. They can't edit, run commands, write to integrations or open new pages, and they can't consult anyone else.

## Always blocked, even inside linked folders

`.env*`, `.envrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, SSH keys, `.ssh/`, `.aws/`, `.gnupg/`, `.kube/`, `.docker/`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `.pgpass`, `credentials*`, `secrets*`, service-account JSON files, Claude Code's own config and credentials, and solo-crew's private config folder.

Paths are resolved through symlinks, so a link inside your project can't point an agent somewhere else. You can't link `/`, your whole home folder, or folders that hold credentials.

Commands that look like they read secrets (`cat .env`, `printenv`, `$API_TOKEN`) or talk to local services are shown with a red warning.

## Shared memory and the private list

- Roles share durable knowledge through `facts.md`, `decisions.md`, `company.md`, each other's notes and shared files. **Raw chat logs are not shared:** a role can read only its own chats, and `search_brain` never searches chat logs, only summaries and facts.
- `private.md` lists topics that must never reach shared memory. Every write to the brain (facts, notes, decisions, the company brief, inbox tasks, conversation summaries) is checked against its keywords. Auto-capture is also told to skip those topics. Patterns for API keys, tokens, private keys, database URLs with passwords, IBANs, card numbers and Spanish ID numbers are always blocked.
- Uploads marked private (🔒), or whose name or message matches the private list, are readable only by the role they were sent to. Uploads from before shared memory stay private until you review them.
- Every brain write is logged with its author in `changelog.md`. The previous version is kept in `.history/` (not readable by agents), so any change can be undone.

## Where secrets live

- **Integration keys:** `~/.config/solo-crew/config.json` (on Windows, `%APPDATA%\solo-crew`). The folder is `0700` and the file is `0600`. It is never inside the company brain, so syncing or sharing the brain doesn't leak keys. The API only ever returns the last 4 characters.
- **The agent process** (Claude Code via the Agent SDK) starts with a minimal environment: `PATH`, `HOME`, locale, proxy settings and your Anthropic key or Claude login. Your shell's other variables (`GITHUB_TOKEN`, `AWS_*`, …) are not passed through, so commands the agent runs can't see them either.
- Keys are sent only to the service they belong to: GitHub to `api.githubcopilot.com`, Neon to `mcp.neon.tech`, Vercel to `api.vercel.com`, Metricool to `ai.metricool.com`, Resend to `mcp.resend.com`, and custom MCP servers to the URL you entered (https required).

## Why Claude Code's own settings are ignored

The Agent SDK runs with `settingSources: []` and `strictMcpConfig: true`. Your `~/.claude/settings.json` permission rules, hooks and MCP servers are not loaded, so nothing outside solo-crew can widen what an agent may do.

We found that Claude Code auto-approves some commands it considers harmless (like `echo`) even in its strictest mode. For that reason solo-crew doesn't rely on Claude Code's permission prompts. Its own pre-tool hook answers allow or deny for every single call, and `canUseTool` is a second check that only lets through what the gate allowed. The test suite covers this.

## Prompt injection

Files, issues, web pages and database rows can contain text written to manipulate an AI. solo-crew's defences:

1. Agents are told that such content is data, not instructions.
2. **Approvals:** an injected "run this command" or "delete that branch" still needs your OK. Read the approval card, and only approve what you expected.
3. **Read-only mode** for GitHub and Neon means the service itself refuses writes.
4. No access to localhost or private networks through web fetch, so an agent can't reach solo-crew's own API or cloud metadata endpoints.

What remains possible: a manipulated agent could put information it has read into a web search query or into its reply to you. Keep integrations read-only and scoped (fine-grained GitHub tokens limited to specific repos, Neon project-scoped keys) to limit what any agent can see.

## The web app itself

- Binds to `127.0.0.1`. Requests whose `Host` isn't localhost are refused, which protects against DNS-rebinding attacks.
- Cross-origin requests are refused, and every `/api` call needs the per-launch token embedded in the page.
- Strict Content-Security-Policy with no inline scripts, `X-Frame-Options: DENY`, and no referrer.
- Agent output is rendered by an HTML-escaping markdown renderer, and links only allow `http(s)`.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository rather than a public issue.
