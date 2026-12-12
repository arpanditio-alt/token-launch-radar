# Token Launch Radar

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![make.fun rank](https://make.fun/badge/token-radar-01/arpanditio-alt/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![make.fun reward](https://make.fun/badge/token-radar-01/arpanditio-alt/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

Entry for the make.fun bounty [**Build the best token launch radar**](https://make.fun/bounty/token-radar-01)
(`token-radar-01`): an offline dashboard that ranks protocols recording no
token yet by implied launch value, with a detail view and a concrete farm
plan for each one.

![Board](screenshots/1-board.png)

## What it does

`main.ts` (Node 22.18+, standard library only, no network) reads the sealed
DefiLlama snapshot at `/input/snapshot.json`, then writes:

- `/output/board.json` — the ranked board (watchlist + early radar), each row
  with implied value, uncertainty band, radar score, model breakdown and
  seven farm steps with cost and time;
- `/output/data.js` — the same board for the dashboard;
- `/output/dashboard/` — `index.html` + `app.css` + `app.js`, a static page
  that renders with no network: board, top-3 cards, search, category / chain /
  tier filters, sortable columns, a per-protocol detail dialog, a live-token
  tab, and the method with its peer-calibration table;
- `/output/screenshots/` — board, detail and filtered views of the dashboard
  rendered on the kit's dev snapshot;
- `/output/dossier.json` — written last with `buildDossier` from
  `vendor/makefun-board.ts` (the kit's library, copied byte for byte), exactly
  as the scorer rebuilds it.

The program is deterministic: same snapshot in, byte-identical output out.
It reads no clock and uses no randomness; the snapshot's `as_of` is its date.
Nothing is hardcoded to a protocol name, and no dev-snapshot data is baked
in — the sealed snapshot is the only input.

## Method (peer-radar-2)

Selection: every watchlist slug (the floor is coverage, never a ceiling),
plus every rankable pre-token protocol below the floor. Wrapped, staked and
bridged products of tokens that already trade, exchanges and versioned pools
are excluded, so WBTC never poses as a launch that has not happened.
Live-token protocols are set aside as facts and used to calibrate the model.

Implied value is peer-calibrated, not a flat multiple:

```
peer_multiple = category median of live mcap/TVL (ratios clipped 0.02x–1.50x),
                shrunk toward the global live median by peer count, clamped 0.05x–0.65x
implied = TVL x peer_multiple
        x (1 + clamp(change_7d, -50, 80)% x 0.35)          # 7d growth, damped
        x (0.65 + min(age_days, 1095)/1095 x 0.35)         # survival recording no token
        x (1 + min(chains-1, 9) x 0.01)                    # multi-chain breadth, capped
```

Each row also carries an uncertainty band (wider when a category has few live
peers or the listing age is unknown) and a 0–100 radar score for farm
priority — deliberately not the same as implied value. Rank always follows
implied value. The dashboard recomputes every row from its snapshot figures
and checks the number `board.json` carries.

Farm plans are seven steps derived from the protocol's own record (category,
chains, TVL, age): wallet setup, the category's core action on a cheap chain
it actually runs on, a weekly cadence, the hold, a safety check, the claim,
and the log — each with its cost and time. Capital tiers run $50–$250.

Implied value ranks opportunity; it is not financial advice. A protocol
recording no token may never issue one, or may issue one with no allocation
to farmers.

## Run it locally

```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-kit/input/snapshot.json
# open out/dashboard/index.html in a browser (detail: #p=<slug>, filtered: #category=Dexs)
node tests/run-test.mjs   # two-run determinism + gate-shape checks
```

## Licence

MIT — see `LICENSE`. `vendor/makefun-board.ts` is make.fun's dossier library
from the official kit, copied unchanged.
