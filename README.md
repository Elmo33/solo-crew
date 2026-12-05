# solo-crew

**A whole company's worth of AI specialists for one person.**
Click a specialist, tell them what you need, and let them consult each other. They all share one "company brain", so you never re-explain your business again. With your permission, they can work directly in your code, GitHub, Neon and Vercel.

```
┌──────────────────┬──────────────────────────────────────────────────┐
│ 🧭 Chief of Staff │  📣 Marketing                                     │
│ 🗺️ Product        │                                                  │
│ 🎨 Designer       │          Plan a giveaway for our launch week  ▌  │
│ 🏛️ Architect      │                                                  │
│ 💻 Engineer   (1) │  ⚖️ Consulted Legal ▸ answered                    │
│ 🧪 QA             │  📥 Added to Content's inbox: write 3 posts      │
│ 🚀 DevOps         │  💾 Saved to decisions.md                         │
│ 🛡️ Security       │                                                  │
│ 📣 Marketing  ●   │  Here's the plan. Legal flagged two rules for    │
│ ✍️ Content        │  giveaways in Spain, so I added them to step 2…  │
│ 💬 Support        │                                                  │
│ ⚖️ Legal          │                                                  │
│ 📊 Finance        │  [ Message Marketing…  (type @ to mention) ] Send│
│ 🧠 Company brain  │                                                  │
└──────────────────┴──────────────────────────────────────────────────┘
```

Built for solo founders and indie hackers who run the whole system themselves.

> **v0.2:** specialists can now work in your repos and connected services, with an approval card for anything that changes something. See [Integrations and security](#integrations-and-security).

## What you get

- **🧭 The right specialist, automatically:** tell the Chief of Staff anything. A law question moves to Legal, a bug to the Engineer, with a brief so you don't repeat yourself. If that specialist isn't on your team, you get a button to add them. Questions that cut across specialists get their opinions or a discussion between them, and any specialist can offer to hand over or bring in a colleague.
- **⚖️ Law library:** the official text of 30+ laws (EU, Spain, UK, US) downloaded from EUR-Lex, BOE, legislation.gov.uk and the eCFR, searchable article by article and refreshed monthly. Legal answers from the law itself, with citations.
- **🏠 Today:** one page with what needs you (approvals, alerts, follow-ups due, open tasks), your key numbers with trends, AI spend, what the automations did and what the team learned.
- **👥 Your team:** switch on only the specialists you need, or create your own (community manager, recruiter, data analyst…).
- **⏱ Automations:** specialists working on a schedule while you're away: morning brief, production health check, daily numbers, tomorrow's posts, feedback triage, weekly costs, weekly review, a monthly compliance check, and **launch mode** (a fresh post every hour during a hype week).
- **🤝 Pipeline:** partners, press, sponsors, investors and contributors, with stages and follow-up dates the specialists keep up to date.
- **📈 Key numbers:** signups, users per hour, donations, costs… recorded by specialists or by you, with history.
- **💳 Spend control:** cost per message, chat and specialist, a daily budget that pauses everything when reached, and a cheaper or stronger model per specialist.
- **🛡️ Trust & compliance kit:** a data map, processors, **policy versions (which users each one applies to)**, consents, an IP register, incidents and a due-diligence checklist. Legal keeps it current, so a buyer, investor or regulator finds nothing missing.

## Why

When you're one person running a product, every AI chat starts cold. You re-explain what the product is, who it's for and what you decided last week. The marketing chat doesn't know what legal said, and generic "act as a lawyer" prompts give generic answers.

solo-crew fixes that with three ideas:

1. **Specialists, not one assistant.** 13 roles, each with its own job description, notes and conversation history.
2. **A shared company brain.** A folder of plain markdown files (your product, users, voice, goals and decisions) that every specialist reads before answering and writes to when you decide something.
3. **Colleagues talk to each other.** Marketing can ask Legal mid-answer, Product can check costs with Finance, and anyone can drop a task in someone else's inbox. You see every consult inline and can expand it.

## Quick start

Requires **Node.js 18.14+** (the current LTS is best) and **Git**.

```bash
git clone https://github.com/Elmo33/solo-crew.git
cd solo-crew
npm install
npm start                   # → http://localhost:4747
```

**Sign in to Claude** in one of two ways:
- **Use your Claude plan (Pro, Max…):** install Claude Code, run `claude` once and follow the browser login. solo-crew uses the same login.
  - macOS / Linux: `curl -fsSL https://claude.ai/install.sh | bash`
  - Windows PowerShell: `irm https://claude.ai/install.ps1 | iex`
- **Or use an API key:** copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`.

**Windows from scratch** (PowerShell):

```powershell
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Git.Git
irm https://claude.ai/install.ps1 | iex
# close PowerShell, open a new (normal) one, then:
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned   # lets npm run
cd $HOME
git clone https://github.com/Elmo33/solo-crew.git
cd solo-crew
npm install
claude            # log in once, then type /exit
npm start
```

Then:
1. Click **🧭 Chief of Staff** and say *"let's set up the company brief"*.
2. Open **🔌 Integrations & access**. Link your project folder to the Engineer, QA and so on, and connect GitHub, Neon or Vercel for the roles that need them.

Just want to look around? `npm run demo` runs offline with canned replies.

## Integrations and security

Specialists run on the **Claude Agent SDK**, the engine behind Claude Code. Each one can:

| | What | Needs your approval? |
|---|---|---|
| 📁 | Read the project folders you link to that role | no |
| ✏️ | Edit files in folders you marked "can edit" | **yes**, or "always" per folder |
| ⌨️ | Run shell commands (if you enable it for that role) | **yes, every command** |
| 🐙 | GitHub: read code, issues and PRs; create issues or PRs | reads no; writes **yes** (or read-only mode) |
| 🟢 | Neon: inspect schema, run queries, manage branches | reads no; writes **yes** (or read-only mode) |
| ▲ | Vercel: projects, deployments, build logs (read-only) | no |
| 📅 | Metricool: social analytics; schedule or edit posts | reads no; scheduling **yes** |
| ✉️ | Resend: domains, contacts, broadcasts; send emails | reads no; sending **yes** |
| 🔌 | Any other remote MCP server | reads no; writes **yes** |
| 🌐 | Search the web / open a page | search no; new site **yes** (once) |

When an agent needs approval, you get a card showing exactly what it wants to do (the command, the diff, the API call). You choose **Deny**, **Allow once** or **Always**. Everything not listed above is blocked. `.env` files and credentials are blocked even inside linked folders. Integration keys are stored only on your machine (`~/.config/solo-crew`, owner-only permissions) and are never given to the AI.

**Read [SECURITY.md](SECURITY.md)** for the full model.

### Connecting services

| Service | What to create | Tip |
|---|---|---|
| GitHub | [Fine-grained personal access token](https://github.com/settings/personal-access-tokens) | Limit it to the repos you want; read-only permissions are safest |
| Neon | API key (Neon Console → Account settings → API keys) | Keep "read-only" ticked unless you want agents to change databases |
| Vercel | [Access token](https://vercel.com/account/tokens) scoped to your team | Read-only by design: Vercel's own MCP server only accepts allow-listed apps, so solo-crew uses Vercel's REST API |
| Metricool | API key (Metricool → Account settings → API) | Key access needs Metricool's Advanced plan |
| Resend | [API key](https://resend.com/api-keys) | A "Sending access" key limited to your domain is safest |
| Anything else | URL of a remote MCP server (+ token, any header name) | https only |

## Other AI providers

You can use OpenAI, OpenRouter or a local model (Ollama) with `CREW_PROVIDER=openai` (see `.env.example`). That uses the plain chat engine: specialists, consults and the brain all work, but there's **no file access, commands or integrations**. Those need the Claude engine.

## How it works

```
 you ──► 📣 Marketing ──ask_colleague──► ⚖️ Legal        (answer comes back into Marketing's reply,
            │                                             and is also kept in Legal's own chat)
            ├──handoff──────► inbox/content.md            (task for later; badge appears in sidebar)
            ├──log_decision─► decisions.md                (every role sees it from now on)
            └──save_my_notes► roles/marketing.md          (Marketing's long-term memory)
```

**Files:** drop files or images into a chat, paste a screenshot, or click the 📎 paperclip. Up to 10 files of 25 MB each per message. They're saved in that specialist's folder (`~/.solo-crew/files/<role>/uploads`), and the specialist opens them like any other file, images and PDFs included. Each upload is indexed with the message it came with. Every specialist is told what's in its folder, and **📁 Files** in the chat header lists everything it received or saved. Click any file to open it.

**Chats:** each specialist has as many chats as you like. Click a specialist in the sidebar to see its chats, and use **＋ New chat** to start one. Chats get a title from their first message, and you can rename (✎) or archive (🗄) them. Starting a new chat is cheaper than continuing a long one, because a chat only sends its own history, and the shared memory carries everything durable across chats and roles. Questions colleagues asked a specialist go into its own "Questions from colleagues" chat.

**Shared memory:** by default, every role knows everything durable you told any role.
- **Auto-capture:** after every reply, a small model (Claude Haiku) pulls out facts, decisions and open questions and adds them to `facts.md`, deduplicated, with date and source role. Long logs are archived to `facts-archive/` and summarised, never dropped.
- **Shared reading:** every role sees `company.md`, `decisions.md`, `facts.md`, `private.md`, a digest of every other role's notes, and the files the others shared.
- **Search:** `search_brain` searches notes, facts, decisions, inboxes, conversation summaries and shared files. It never searches raw chat logs.
- **Shared uploads:** files you upload are shared with every role and listed in `files/INDEX.md`. Click 👥/🔒 on a file before sending to keep it private to that specialist.
- **No approval for memory, but you can undo:** writes to the brain happen without an approval card. Each one is logged in `changelog.md` and under **🧩 Shared memory**, where **Undo** restores the previous version.
- **The exception list:** `private.md` lists what is never shared (for example salary figures, confidential letters, ID numbers, secrets). Its keywords drive an automatic filter on every write, and auto-capture is told to skip those topics. Secrets, IBANs and ID numbers are always blocked. Other roles can't read a specialist's raw chats or its private files.

**Every request** to a specialist includes its job description, the shared team rules, `company.md`, its own notes, its own inbox and the latest decisions. The Chief of Staff also sees every open inbox item across the team, which makes it good for "what should I do today?".

**Agents can use these tools:**

| Tool | What it does |
|---|---|
| `ask_colleague(role, question)` | Get another specialist's opinion right now. Several consults run in parallel. |
| `handoff(role, task)` | Put a task in another role's inbox for later |
| `complete_inbox_task(match, outcome)` | Tick off an inbox task |
| `save_my_notes(content)` | Update its own long-term notes |
| `log_decision(decision)` | Add to the shared decision log |
| `update_company_brief(content)` | Update `company.md` when company-wide facts change |
| `read_brain_file(path)` | Read any other brain file |

A consulted colleague answers in one shot with read-only access, so consults can't loop or snowball.

**The company brain** lives in `~/.solo-crew/` (change it with `CREW_HOME`):

```
~/.solo-crew/
├── company.md          one-page brief everyone reads
├── decisions.md        cross-role decision log
├── roles/<role>.md     each specialist's notes
├── inbox/<role>.md     tasks handed to each specialist
└── conversations/      chat history (JSON); "New chat" archives the old one
```

It's just files. You can edit them in the app (🧠 Company brain), in your editor, or `git init` them for history. Put the folder in Dropbox or iCloud to use it across machines.

## The crew

| | Role | Use for |
|---|---|---|
| 🧭 | Chief of Staff | Priorities, standups, routing work, setting up the brief |
| 🗺️ | Product Manager | Specs, roadmap, what not to build |
| 🎨 | Designer | UX flows, UI critique, onboarding |
| 🏛️ | Architect | System design, tech choices |
| 💻 | Engineer | Implementation help, debugging |
| 🧪 | QA | Test plans, bug repro, release checks |
| 🚀 | DevOps | Deploys, hosting, monitoring, costs |
| 🛡️ | Security | Auth, secrets, data exposure |
| 📣 | Marketing | Positioning, launches, channels, partners |
| ✍️ | Content | Posts, emails and copy in your voice |
| 💬 | Support | User replies, FAQ, feedback triage |
| ⚖️ | Legal | Terms, privacy, contracts, from the actual text of the law |
| 📊 | Finance | Pricing, costs, runway (**not an accountant**) |

**Add or change a role:** edit or add a file in `agents/`. The frontmatter `name` and `description` plus the body are the role's prompt. Icons, titles and groups for the built-in roles live in `app/agents.js` (`ROLE_META`). Custom roles get a 🤖 and appear under "Other". Add a matching `templates/company/roles/<name>.md` if you want a starter notes file.

## Bonus: use the same crew inside Claude Code

If you prefer the terminal, the same roles install as **Claude Code subagents** that **share the same brain**:

```bash
./install.sh                   # agents → ~/.claude/agents, commands → ~/.claude/commands
./install.sh --project .       # or only for one repo
./install.sh --uninstall
```

In Claude Code you then get `/crew-onboard`, `/crew-standup`, `/crew-remember <fact>` and `/crew-ask <role> <request>`, and can say "use the qa agent to…". A decision made in the app is visible in Claude Code and the other way round.

## Project foundation

solo-crew is set up so it can stay open source **and** be licensed, sold or offered commercially later:
[CONTRIBUTING.md](CONTRIBUTING.md) (CLA + DCO sign-off), [CLA.md](CLA.md), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) (`npm run licenses`), [PRIVACY.md](PRIVACY.md), [TRADEMARKS.md](TRADEMARKS.md), [docs/due-diligence.md](docs/due-diligence.md) and [CHANGELOG.md](CHANGELOG.md).

## Privacy

Everything runs on your computer. The company brain, your chats and your keys are local files. The only data that leaves your machine is what goes to Claude (or the provider you chose) and to the services you connected. Legal and finance agents help you prepare and understand; they are not professional advice.

## Development

```bash
npm test          # unit + security tests, plus an end-to-end test that drives the
                  # real Agent SDK against a local fake of the Claude API (offline)
npm run demo      # offline mock provider, brain in ./.demo-brain
```

The code is small on purpose: `app/server.js` (HTTP and SSE), `app/engine-agent.js` (Agent SDK engine), `app/gate.js` (the security gate), `app/config.js` (private keys and access), `app/agents.js` (prompts, brain tools, plain chat engine), `app/providers.js`, `app/brain.js`, and `app/public/` (vanilla JS UI, no build step). See [docs/architecture.md](docs/architecture.md).

## Roadmap

- Token-by-token streaming (today you see live progress: consults, handoffs, saves)
- One-click OAuth for integrations (today: tokens)
- More built-in integrations (Stripe, Metricool, Google Analytics, Gmail)
- "Meeting" mode: put one question to several specialists and get a joint recommendation
- Role packs (SaaS, mobile app, e-commerce, agency)

## License

MIT
