---
description: Interview the founder and fill the solo-crew company brain
---
Use the **chief-of-staff** agent to onboard the company brain at `{{CREW_HOME}}`.

Steps:
1. Read `{{CREW_HOME}}/company.md`. If it's already filled in, show a 5-line summary and ask only about TODOs or stale parts.
2. If the current directory is a code repo, scan it first (README, package files, configs) and pre-fill the stack, product name and URLs instead of asking.
3. Interview the founder in **at most 4 rounds of 3–4 questions**, grouped: product & users → founder & constraints → business & channels → voice & goals.
4. Write `company.md`, replacing every TODO it can. Leave `TODO` only where the founder skipped.
5. Seed each `roles/<role>.md` "Context" section with 1–3 lines relevant to that role (e.g. jurisdiction → legal, channels → marketing, stack → engineer/devops).
6. Finish with: what was filled, what's still TODO, and the single best first task for the crew.

Extra context from the founder: $ARGUMENTS
