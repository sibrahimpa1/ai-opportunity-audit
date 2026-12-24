# Waypoint: an AI opportunity audit you can defend

Waypoint turns the first week of an automation engagement into a sourced, scored 90-day roadmap. The consultant collects SOPs, interview notes, the tool list and rough volumes. Claude maps the client's workflows into steps and says what each one involves. Code then checks every claim against the sources: the evidence quote must exist, each volume and handling time must have been said by someone, and the sources' own words override the model's labels (a "judgement call" can't be scored as a rule, and a step that touches payments is marked as money). A fixed rubric scores each step. Rules pick Make/Zapier, a Claude agent with review, AI assistance with a person deciding, or leaving it alone. A planner fits the work into three 30-day sprints. The report goes to the client only when every number is sourced, confirmed by the client, or stated as the consultant's assumption.

**Live demo: https://sibrahimpa1.github.io/ai-opportunity-audit/**

The demo is a made-up commercial cleaning company, Halden Facilities, and its consultant Alex Morgan. Switch between Alex and the client's operations director, Rita, at the top right. You can:
- open any step on the process map to see its evidence, its numbers and where they came from, the fit score, and why it got its recommendation;
- fix what the checks found: link the real source line for a step whose quote was made up, or take the number the sources give instead of the model's;
- as Rita, confirm the estimates nobody said out loud;
- change a recommendation (with a reason, which goes into the report) or leave a step out;
- change the hourly rate, build day rate, sprint capacity or minimum hours under Rubric and watch the map, opportunities, roadmap and report recompute;
- publish the report once nothing is open; any later edit withdraws it;
- open **Delivery** to see the roadmap being shipped and measured, and **Admin** for the jobs, integrations, roles and audit log behind it.

![The process map: every step colour-coded by recommendation, with hours, value, risk and what the checks found](docs/screenshots/map.png)

## What it does

- **Every step is sourced.** Each step must quote a line that is really in the SOPs or interviews (at least four words). If it isn't, the step is blocked and the line that does talk about it is offered instead.
- **Numbers someone actually said.** Monthly volume and minutes per item must come with a quote that contains the number. When the model's number isn't in the sources, the number the sources give is suggested ("INT-2 says 60"). Numbers nobody gave are estimates until the client confirms them, or the consultant states them as assumptions in the report.
- **The sources overrule the model.** If an interview calls a step a judgement call, it is scored as one. Steps whose sources mention payments, bank details or sensitive data are marked, and that changes the risk and the recommendation.
- **Duplicates counted once.** Two steps in the same workflow, on the same systems, describing the same work are merged.
- **A rubric, not a vibe.** Fit is decision type, input structure, API availability and volume, with visible weights. Hours saved, value per year, build days, running cost and payback come from the step's numbers and the settings.
- **Build or buy by rule.** Too few hours: leave it. No API on a simple, low-volume step: leave it (screen-scraping is brittle). A judgement call or a high-risk step: AI drafts, a person decides. Unstructured input: a Claude agent with review. Otherwise: a Make or Zapier workflow. The report says what not to automate, and why.
- **A roadmap that respects reality.** Highest return first, a step never before what it depends on (a step that unlocks a high-return step inherits its priority), and no sprint over capacity. Blocked steps wait until their sources are fixed.
- **A report the client can check.** The client-facing document lists where every number comes from: a source line, the client's confirmation, or the consultant's assumption.

## Run it

```bash
python -m waypoint demo    # the checked map, fixes and confirmations, the roadmap, publishing, the evals
python -m waypoint plan budget=20000 horizon=24 max_risk=medium   # the best plan under those limits
python -m waypoint eval    # planted mistakes that must be caught, and the guardrails
python -m waypoint site    # rebuild the live demo
pip install -r requirements.txt && python -m pytest -q
```

Python 3.9+ with the standard library. The tests also use Node.js, to check that the browser's scoring gives the same answers as Python. No API key is needed: Claude's map is recorded in `waypoint/recorded.json`. With `WAYPOINT_LIVE=1` and `ANTHROPIC_API_KEY`, `engagement.extract` asks Claude for the same JSON (schema in `waypoint/schema.json`) from the sources, and every check stays the same. For a real engagement, replace `waypoint/data.py` with the client's documents and tool list.

## How it works

| Part | File | What it decides |
|---|---|---|
| Sources | `waypoint/data.py` | The client's SOPs, interviews and tools, the rubric settings and the solution types |
| Audit | `waypoint/audit.py` | Source checks, number checks and suggestions, label corrections from the sources, duplicates, fit, risk, the recommendation, value and payback, the roadmap, what blocks publishing |
| Planner | `waypoint/planner.py` | The best plan for a budget, build capacity, risk limit and changes per team; why a step is out; what one more of each limit adds |
| Ranges | `waypoint/ranges.py` | How sure each number is, from where it came from; the Monte Carlo range of the plan; which numbers could change it |
| Flow | `waypoint/flow.py` | Queues and waiting times per role, today and after each sprint |
| Engagement | `waypoint/engagement.py` | Who may change what (the consultant links sources, overrides and changes the rubric; the client confirms numbers), publishing, and withdrawing on any edit |
| Evals | `waypoint/evals.py` | Mistakes planted in the recorded output, each of which must be caught, no false alarms on correct steps, and the guardrails |
| Browser | `web/scoring.js`, `web/engine.js` | The same scoring, planner, ranges and simulation in the page; `tests/test_parity.py` requires the same numbers as Python |

## The service: delivery and benefits tracking

The audit's numbers are a forecast. After the report goes out, a FastAPI service with a SQLite store checks them against what the client's systems show, as background jobs with retries and idempotency keys, four roles and a hash-chained audit log.

- **Shipped means switched on.** The builder marks a step live with the id of its Make scenario or agent. A job asks the platform whether it exists and is on; a scenario that is switched off goes straight to the error queue.
- **Measured savings, every Monday.** A job per live automation pulls last week's runs: items handled, and items a person still had to handle. Hours saved are set against the business case the report was published with. In the demo, the quote-reading agent hands about a third of the emails to a person (scanned PDFs), and the service says so.
- **Volumes checked in Xero and Deputy.** For planned steps whose system has an API, a job counts the real monthly volume. A number off by more than 30% for two weeks in a row is flagged with who gave it: a source quote, the client's confirmation or the consultant's assumption. In the demo, Xero shows about 140 overdue invoices a month, not the 60 Alex assumed, and Deputy about 50 timesheets, not the 12 Rita confirmed.
- **Re-plan with the client's approval.** When measured numbers change the order of the remaining sprints, the service proposes a re-plan. Only the consultant can send it and only the client can approve it; version 2 of the report is then emailed once, even when the first send times out.
- **Admin.** The error queue (with retry and drop), the integrations and the environment variables each needs, who may do what, settings, and the audit log, whose chain breaks if any entry is edited.

```bash
python -m waypoint service              # the delivery demo: Mon 7 Dec to Mon 11 Jan on a fake clock
cp .env.example .env                    # set WAYPOINT_SECRET in it
docker compose up -d                    # the API on http://localhost:8014
docker compose exec waypoint python -m waypoint token alex   # a signed token for the Authorization header
```

Every integration (Make, the Claude agent's run log, Xero, Deputy, email) is an adapter, and only the mocks are included: connecting a real account means writing that adapter's `request` method. `WAYPOINT_DEV=1` accepts a plain `X-User` header and serves `/docs`, for your own machine only.

**Safety and recovery.** Calls need a signed, expiring token, and the client can't see jobs, logs or the audit log. A job is claimed with a lease, so a crashed worker's job is picked up again and two workers never run the same one. A re-plan moves forward once, even with two approvals at the same moment. Reports, measured volumes and the weekly schedule survive a restart. A workflow map from the model is validated before anything uses it. The container runs as a non-root user on a read-only file system.

| Part | File | What it decides |
|---|---|---|
| Service | `waypoint/service.py` | Shipping and verifying, the weekly measurement jobs, deviations and flags, re-plans and new report versions, who may do what |
| API | `waypoint/api.py` | The HTTP endpoints: signed tokens, request limits, security headers, health and readiness |
| Platform | `waypoint/platform/` | The SQLite store with transactions, jobs with leases, retries and an error queue, tokens and roles, the audit chain, adapters with mocks, structured logs |

## Design choices

- **Code decides, Claude drafts.** Claude is good at reading messy notes and turning them into a process map. Whether a claim is supported, what a step is worth, and what to build are decided by code the client can read.
- **The map is the home screen.** Consultants and operations people think in workflows and who does what, so the first view is swimlanes, not a dashboard. Value and effort get a chart only where a chart helps: the opportunity matrix.
- **Show the evidence where the decision is.** Every step opens to its quote, its numbers and their sources, and the reason for its recommendation, with the fix one click away.
- **Say what not to do.** Leaving a step alone is a recommendation with a reason, not an omission.

## Screenshots

| | |
|---|---|
| ![A step: the checks, its evidence, sourced numbers, fit and recommendation](docs/screenshots/step.png) | ![Value against build days, and steps ranked by return](docs/screenshots/opportunities.png) |
| ![The 90-day roadmap with sprint capacity and what not to automate](docs/screenshots/roadmap.png) | ![The client report](docs/screenshots/report.png) |
| ![Delivery: live automations measured against the business case, and the volumes the client's systems disproved](docs/screenshots/delivery.png) | ![Admin: jobs, incidents, integrations, roles and the audit log](docs/screenshots/admin.png) |

## License

MIT, see [LICENSE](LICENSE). All people, companies and documents are made up.
