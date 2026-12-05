# solo-crew

**A whole company's worth of AI specialists for one person.**
Click a specialist, tell them what you need, and let them consult each other. They all share one "company brain", so you never re-explain your business again.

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

## Why

When you're one person running a product, every AI chat starts cold. You re-explain what the product is, who it's for and what you decided last week. The marketing chat doesn't know what legal said, and generic "act as a lawyer" prompts give generic answers.

solo-crew fixes that with three ideas:

1. **Specialists, not one assistant.** 13 roles, each with its own job description, notes and conversation history.
2. **A shared company brain.** A folder of plain markdown files (your product, users, voice, goals and decisions) that every specialist reads before answering and writes to when you decide something.
3. **Colleagues talk to each other.** Marketing can ask Legal mid-answer, Product can check costs with Finance, and anyone can drop a task in someone else's inbox. You see every consult inline and can expand it.

## Quick start

Requires **Node.js 18+**. No dependencies to install.

```bash
git clone https://github.com/<you>/solo-crew.git
cd solo-crew
cp .env.example .env        # add your API key
npm start                   # → http://localhost:4747
```

Just want to look around first? `npm run demo` runs with canned offline replies and no API key.

Then click **🧭 Chief of Staff** and say *"let's set up the company brief"*. It interviews you and fills in the brain that every other specialist reads.

## Choosing an AI provider

Set it in `.env`:

| Provider | `.env` |
|---|---|
| **Claude** (default) | `ANTHROPIC_API_KEY=sk-ant-…` (optional `CREW_MODEL=…`) |
| OpenAI | `CREW_PROVIDER=openai` `OPENAI_API_KEY=…` `CREW_MODEL=…` |
| OpenRouter, Groq, Together… | `CREW_PROVIDER=openai` `OPENAI_API_KEY=…` `CREW_BASE_URL=https://openrouter.ai/api/v1` `CREW_MODEL=…` |
| Local (Ollama, LM Studio) | `CREW_PROVIDER=openai` `CREW_BASE_URL=http://localhost:11434/v1` `CREW_MODEL=llama3.1` |

With Claude, agents can also **search the web** for current facts like laws, prices, competitors and platform rules. Turn it off with `CREW_WEB_SEARCH=0`.

Any model works, but consults and memory rely on tool calling, so use a model that supports tools.

## How it works

```
 you ──► 📣 Marketing ──ask_colleague──► ⚖️ Legal        (answer comes back into Marketing's reply,
            │                                             and is also kept in Legal's own chat)
            ├──handoff──────► inbox/content.md            (task for later; badge appears in sidebar)
            ├──log_decision─► decisions.md                (every role sees it from now on)
            └──save_my_notes► roles/marketing.md          (Marketing's long-term memory)
```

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
| ⚖️ | Legal | Terms, privacy, contracts (**not a lawyer**) |
| 📊 | Finance | Pricing, costs, runway (**not an accountant**) |

**Add or change a role:** edit or add a file in `agents/`. The frontmatter `name` and `description` plus the body are the role's prompt. Icons, titles and groups for the built-in roles live in `app/agents.js` (`ROLE_META`). Custom roles get a 🤖 and appear under "Other". Add a matching `templates/company/roles/<name>.md` if you want a starter notes file.

## Bonus: Claude Code mode (for hands-on coding)

The web app's specialists can't see your code; you paste what they need. For real code work, the same roles are available as **Claude Code subagents** that read and edit your repo **and share the same brain**:

```bash
./install.sh                   # agents → ~/.claude/agents, commands → ~/.claude/commands
./install.sh --project .       # or only for one repo
./install.sh --uninstall
```

In Claude Code you then get `/crew-onboard`, `/crew-standup`, `/crew-remember <fact>` and `/crew-ask <role> <request>`, and can say "use the qa agent to…". A decision made in the app is visible in Claude Code and the other way round.

## Privacy and security

- Runs on your machine and listens on `127.0.0.1` only. It refuses cross-site requests and requests for other hostnames.
- Your brain and chats stay in local files. The only data that leaves your machine is what's sent to the AI provider you chose.
- Agents are told never to store secrets or users' personal data in the brain. Still, don't paste secrets into chats.
- Legal and finance agents help you prepare and understand. They are not professional advice.

## Development

```bash
npm test          # unit tests (node:test, no deps)
npm run demo      # offline mock provider, brain in ./.demo-brain
```

The code is small on purpose: `app/server.js` (HTTP and SSE), `app/agents.js` (prompts, tools, agent loop), `app/providers.js` (Anthropic, OpenAI-compatible and mock adapters), `app/brain.js` (files), and `app/public/` (vanilla JS UI). See [docs/architecture.md](docs/architecture.md).

## Roadmap

- Token-by-token streaming (today you see live progress: consults, handoffs, saves)
- File and image uploads (attach a contract for Legal, a screenshot for the Designer)
- "Meeting" mode: put one question to several specialists and get a joint recommendation
- Optional read-only access to a local repo for the Engineer, Architect and QA
- Role packs (SaaS, mobile app, e-commerce, agency)

## License

MIT
