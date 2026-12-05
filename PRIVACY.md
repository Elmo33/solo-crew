# Privacy: what solo-crew does with your data

solo-crew is software you run on your own computer. There's no solo-crew server, account or analytics. **The solo-crew project receives no data from you at all.**

## What stays on your computer

| Data | Where |
|---|---|
| Company brain: notes, facts, decisions, pipeline, metrics, chats, uploaded files | `~/.solo-crew/` (or `CREW_HOME`) |
| Integration keys, access settings, automations, spend log, alerts | `~/.config/solo-crew/` (owner-only permissions) |

You can read, back up, export or delete all of it as plain files.

## What leaves your computer, and to whom

solo-crew only sends data where you point it:

- **Your AI provider.** By default that's Anthropic (Claude): your messages, the company brain context and file contents the specialists read are sent to it to generate replies. Anthropic's own terms and privacy policy apply. Other providers (OpenAI, OpenRouter, a local model) are your choice.
- **Services you connect** (GitHub, Neon, Vercel, Metricool, Resend, custom MCP servers): only when a specialist uses them, with your keys, under those services' terms.
- **Web search and pages** a specialist opens.

No telemetry, crash reports or usage statistics are collected by solo-crew.

## If you use solo-crew for a business

You're responsible for what you put into it and for your own users' data. Don't paste end users' personal data into chats unless your privacy policy allows sending it to your AI provider. The built-in private list (`private.md`) and secret filters help keep sensitive things out of shared memory, but they are a safety net, not a guarantee.

## Changes

Changes to this statement are recorded in [CHANGELOG.md](CHANGELOG.md).
