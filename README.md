# Waypoint: an AI opportunity audit you can defend

Waypoint turns the first week of an automation engagement into a sourced, scored 90-day roadmap. The consultant collects SOPs, interview notes, the tool list and rough volumes. Claude maps the client's workflows into steps and says what each one involves. Code then checks every claim against the sources: the evidence quote must exist, each volume and handling time must have been said by someone, and the sources' own words override the model's labels (a "judgement call" can't be scored as a rule, and a step that touches payments is marked as money). A fixed rubric scores each step. Rules pick Make/Zapier, a Claude agent with review, AI assistance with a person deciding, or leaving it alone. A planner fits the work into three 30-day sprints. The report goes to the client only when every number is sourced, confirmed by the client, or stated as the consultant's assumption.

**Live demo: https://sibrahimpa1.github.io/ai-opportunity-audit/**

The demo is a made-up commercial cleaning company, Halden Facilities, and its consultant Alex Morgan. Switch between Alex and the client's operations director, Rita, at the top right. You can:
- open any step on the process map to see its evidence, its numbers and where they came from, the fit score, and why it got its recommendation;
- fix what the checks found: link the real source line for a step whose quote was made up, or take the number the sources give instead of the model's;
- as Rita, confirm the estimates nobody said out loud;
- change a recommendation (with a reason, which goes into the report) or leave a step out;
- change the hourly rate, build day rate, sprint capacity or minimum hours under Rubric and watch the map, opportunities, roadmap and report recompute;
- publish the report once nothing is open; any later edit withdraws it.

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
| Engagement | `waypoint/engagement.py` | Who may change what (the consultant links sources, overrides and changes the rubric; the client confirms numbers), publishing, and withdrawing on any edit |
| Evals | `waypoint/evals.py` | Mistakes planted in the recorded output, each of which must be caught, no false alarms on correct steps, and the guardrails |
| Browser scoring | `web/scoring.js` | Applying edits, scoring and the roadmap in the page; `tests/test_parity.py` requires the same results as `audit.py` |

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

## License

MIT, see [LICENSE](LICENSE). All people, companies and documents are made up.
