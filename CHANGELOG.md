# Changelog

All notable changes. Versions follow [semantic versioning](https://semver.org/).


## Unreleased
- Routing: the Chief of Staff sends each request to the specialist who should do it (your chat moves there with a brief), offers to add a specialist who isn't on the team, and offers opinions or a discussion when a request spans several. Every specialist can offer a handover or a colleague's opinion. New `route` tool and chat cards with one-click actions.
- Law library: the official text of 30+ laws (EU, Spain, UK, US) downloaded from EUR-Lex, BOE, legislation.gov.uk, eCFR and California leginfo into the brain, one heading per article. New `search_law` and `read_law` tools for every specialist, a Today card, `npm run law-pack`, and a monthly refresh that only rewrites laws whose text changed.
- Legal works from the actual law: a `legal/library.md` of official sources (EUR-Lex, BOE, legislation.gov.uk, eCFR and more) that open without approval, precise citations, and no more boilerplate "consult a lawyer".

## 0.4.0 (2026-12-05)
- Today dashboard, automations (with launch mode), metrics, pipeline/CRM, spend tracking with a daily budget and a model per specialist
- Choose your team; create custom specialists
- Trust & compliance kit for your company (data map, processors, policy versions, consents, IP register, incidents, due-diligence checklist) and a monthly compliance check
- Project foundation: CLA + DCO, license audit (`npm run licenses`), PRIVACY.md, TRADEMARKS.md, due-diligence file

## 0.3.0 (2026-12-05)
- Shared memory across roles (auto-capture, facts log, search, private list, changelog with undo)
- Multiple chats per specialist; chat attachments with a per-specialist file index

## 0.2.0 (2026-12-05)
- Claude Agent SDK engine with linked folders, commands and integrations (GitHub, Neon, Vercel, Metricool, Resend, custom MCP) behind a security gate with approval cards

## 0.1.0 (2026-12-05)
- First release: specialists, shared company brain, consults and handoffs
