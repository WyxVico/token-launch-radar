# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
![rank](https://make.fun/badge/token-radar-01/WyxVico/token-launch-radar/rank.svg)
![reward](https://make.fun/badge/token-radar-01/WyxVico/token-launch-radar/reward.svg)

An entry for the [token-radar-01 bounty on make.fun](https://make.fun/bounty/token-radar-01).

A token-radar-01 entry: it reads the sealed DefiLlama snapshot, ranks the
protocols that record no token by an implied launch value, and renders an
offline dashboard with a six-step farm plan for every protocol on the board.

## Run

Node 22.18 or later, standard library only, no network:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

With no `--input`, the program reads `/input/snapshot.json`; with no
`MAKEFUN_OUTPUT_DIR`, it writes to `/output`. The output holds `board.json`,
`data.js`, `dashboard/`, `screenshots/` and `dossier.json` (written with the
vendored `buildDossier`). Open `out/dashboard/index.html` in a browser; the
page reads `../data.js` and works fully offline. Runs are deterministic:
the same snapshot always produces byte-identical output.

## The model

Implied value is an expected value, fitted inside the snapshot itself:

```
implied = TVL x category multiple x growth x maturity x breadth x P(launch)
```

- **Category multiple** — the median market-cap/TVL of tokenised protocols
  in the same category, winsorised to [0.02, 1.25] and shrunk toward the
  global median with eight pseudo-peers, so one wild peer cannot set a
  category's multiple.
- **Growth** — the 7-day TVL change through a damped tanh
  (`1 + 0.55 * tanh(change / 14)`): a hot week helps, never dominates.
- **Maturity** — a saturating curve in the days since DefiLlama began
  tracking the protocol: years run without a token are evidence of a real
  business, with diminishing returns.
- **Breadth** — chains served, log-scaled and capped.
- **P(launch)** — the empirical share of the category that already records
  a token, shrunk toward the global share and aged: a protocol many years
  without a launch is a little less likely to launch than a young one.

Candidates are protocols recording no token (`gecko_id` and `symbol` both
null), excluding wrappers, staking shells, bridges, exchanges and version
forks of tokenised parents — the same spirit as the watchlist rule. The
board ranks the top 180 by implied value and always includes every
watchlist protocol. Protocols whose token already trades are counted and
set aside, never ranked. "Records no token" is the snapshot's record, not
proof that none exists; every farm plan starts by verifying that.

## Farm plans

Six steps per protocol — verify, size, enter with a category-specific
action, stay active, review on a cadence, exit — with stated costs, times
and position sizes tiered by the protocol's own TVL.

## Layout

- `main.ts` — the whole program: model, farm plans, output writing.
- `dashboard/` — `index.html`, `app.css`, `app.js`: the offline page.
- `screenshots/` — board, detail and filtered views of the dashboard.
- `vendor/makefun-board.ts` — the kit's dossier library, copied byte for byte.
