# diff-speed-01 — a faster drop-in for makefun-diff 1.0.0

[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/armansuherman56-rgb/diff-speed-01-run-20261126-bot/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/armansuherman56-rgb/diff-speed-01-run-20261126-bot/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

An entry for [Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126): `solve.js` answers exactly as make.fun's own makefun-diff 1.0.0 does on every case, and `main.ts` is the program the harness runs.

How it is faster: lines are interned to integers, the common prefix and suffix are trimmed, an upper bound on the edit distance is built from lines that occur exactly once (their longest increasing run is a skeleton of kept lines, each gap priced by its own exact Myers distance), and Myers's greedy search then walks only the diagonals that can still reach the final diagonal within that bound — the same script, with the same deletion-preferred tie-break, found in about a quarter of the steps. The rebuilt script is checked to be a valid script of the found length, with an unbanded search as fallback.

## Layout

- `solve.js` — the entry: a dependency-free ES module whose `run(input)` returns makefun-diff's patch of `{ old, new }` as one JSON string.
- `main.ts` — the harness program: reads `/input/cases.json`, answers each case with `run`, writes `/output/answers.json`.
- `package.json` — `{"type": "module"}` so `solve.js` loads as an ES module.
- `LICENSE` — MIT.

## Run it

Node 22 or later, nothing to install:

```sh
node main.ts
```

Outside a container, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`.
