# Waypoint

An AI opportunity audit for a services business. It turns SOPs and interview notes into a process map, checks every number against its source, and plans which steps to automate in the next 90 days.

**[Live demo](https://sibrahimpa1.github.io/ai-opportunity-audit/)**. The company, the people and the documents are made up, and the workflow map is sample output, not a live model answer.

![The overview: steps by build days and value, the plan in use and what is still to settle](docs/screenshots/overview.png)

## What you can do

- **See where to start.** Every step sits on one chart by build effort and yearly value, next to the plan in use and the questions still open.
- **Settle the sources.** A quote that isn't in the documents, or a number nobody gave, blocks the step. The right line or number is offered next to it. The consultant fixes sources, the client confirms numbers.
- **Plan under limits.** Set a budget, build days, risk, and how many changes one team can take in 30 days. The planner finds the plan with the best return, says why each other step is out, and shows what a bigger budget would add. Pin a step to a sprint or drag it, keep plans to compare, then put one in use.
- **See the range, not one number.** Each volume and time has a low and a high that depend on where it came from. A simulation gives the range of returns, and the plan lists the numbers that could change it, with the value above which a step is worth building.
- **Find the bottleneck.** A queue simulation shows how busy each role is and how long work waits, today and after each sprint.
- **Start building.** Each step worth building has a blueprint: the flow from trigger to log, the checks to pass before it goes live, the volume from which it pays for itself, and a workflow file for n8n. Claude's answers wait for a person's approval before anything is written.
- **Publish a report** once nothing is open. A later edit withdraws it.
- **Compare with what happened.** Measured hours and volumes sit next to the forecast, and one click plans again with the measured volumes.

| | |
|---|---|
| ![The process map with one step open](docs/screenshots/map.png) | ![The planner: limits, plans compared, sprints and the range of outcomes](docs/screenshots/plan.png) |
| ![Workload per role and waiting time per step](docs/screenshots/workload.png) | ![The client report](docs/screenshots/report.png) |
| ![Measured savings against the forecast](docs/screenshots/delivery.png) | ![A blueprint: the flow, the checks and the volume it needs](docs/screenshots/blueprint.png) |

## Run it

```bash
python -m waypoint demo    # the audit from map to published report
python -m waypoint plan budget=20000 horizon=24 max_risk=medium
python -m waypoint blueprint S-01 S-01.json   # the build plan, and its n8n file
python -m waypoint eval    # planted mistakes that must be caught
python -m waypoint site    # rebuild the demo page
pip install -r requirements.txt && python -m pytest -q
```

Python 3.9 or newer; the core uses only the standard library. The tests also need Node.js.

The service (FastAPI and SQLite):

```bash
cp .env.example .env       # set WAYPOINT_SECRET in it
docker compose up -d       # http://localhost:8014
docker compose exec waypoint python -m waypoint token alex
```

`python -m waypoint service` plays five weeks of delivery on a fake clock.

## How it is built

| File | Role |
|---|---|
| `waypoint/audit.py` | Source checks, fit, risk, recommendation, value |
| `waypoint/planner.py` | Exact search for the best plan, with dependencies, capacity and pins |
| `waypoint/ranges.py` | Ranges by source, Monte Carlo simulation, sensitivity and break-even |
| `waypoint/flow.py` | Queues per role, before and after each sprint |
| `waypoint/blueprint.py` | The build plan and the n8n file for one step |
| `waypoint/engagement.py` | Who may change what, publishing |
| `waypoint/service.py`, `api.py` | Shipping steps, weekly measurement, re-plans, HTTP |
| `waypoint/platform/` | Store, jobs, tokens, audit chain, adapters |
| `web/` | The page. `scoring.js`, `engine.js` and `blueprint.js` repeat the Python calculations |

- **Code decides, the model drafts.** Claude turns notes into a map. Whether a claim is supported, what a step is worth and what to build are decided by code, and the model's labels lose to the words in the sources.
- **The browser and Python agree.** The page plans without a server, so the calculations exist twice. A test requires the same numbers from both, including the simulation.
- **The planner is exact.** It is compared with brute force on random cases, so "best plan" means best under the given numbers and limits.
- **Leaving a step alone is a result.** Low volume, or no API on a simple step, is reported with the reason.

## Security and recovery

Calls need a signed token that expires, and each role sees and does only its part. Jobs are claimed with a lease, so a crashed worker's job runs again and two workers never hold the same one. A re-plan is approved once, even with two approvals at the same moment. Reports, measurements and the schedule survive a restart. The audit log is hash-chained. The page runs under a content security policy, and the container runs as a non-root user on a read-only file system.

## Limits

- Make, the agent's run log, Xero, Deputy and email are mock adapters. A real account needs its adapter's `request` method written.
- The n8n file is a starting draft. It has no credentials, it is switched off, and the fields and addresses of your systems still have to be set. The tests check its structure; it has not been run in n8n.
- `WAYPOINT_LIVE=1` with an `ANTHROPIC_API_KEY` asks Claude for a new map. The tests don't cover that call.
- The low and high shares for each solution are assumptions in `waypoint/data.py`, not measured results.
- One SQLite file, one client per installation.
- The demo page keeps changes in the browser only.

## License

MIT, see [LICENSE](LICENSE).
