# nonogram-solver-01

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/wj-ship-it/nonogram-solver-01/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/wj-ship-it/nonogram-solver-01/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver in one TypeScript file, built for the
make.fun nonogram-solver-01 bounty.

## Method

`main.ts` is the whole solver. It reads the ten puzzles of a set from
`$MAKEFUN_INPUT_DIR` (or `/input`) and writes one `solution.txt` per
puzzle to `$MAKEFUN_OUTPUT_DIR` (or `/output`), inside a single 60-second
run. The method is:

- **Line solving, exact.** Each row and column is solved by a
  forward/backward dynamic program over its block placements: a cell is
  filled when every fitting placement covers it, empty when none does.
  Solved lines propagate to a fixed point, dirty lines only.
- **Cell probing.** Every unknown cell is tried both ways, each trial
  propagated from the cell's own row and column. A value that contradicts
  is ruled out; cells both trials agree on are set for real. Cells are
  probed most-constrained first, and probing stops after a fixed work
  budget so the search branches with what probing found.
- **Depth-first search.** The search branches on a whole line at a time:
  it picks the line with the fewest unknown cells, enumerates every
  placement of its blocks that still fits, probes each placement, drops
  the ones that contradict, and branches on the survivors. A line too
  loose to probe whole falls back to branching on one cell.
- **Work budgets, not the clock.** Everything is budgeted in line solves
  counted deterministically, so two runs of the same set write the same
  bytes. A puzzle that runs out of budget is still answered with its best
  partial grid, so every instance is always answered in the stated format.

## Local results

On the practice set shipped in the competition kit, run as
`MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts`
and scored with the kit's scorer:

- **Score 600,000 of 1,000,000** — 6 of 10 puzzles solved
  (i001–i006), all 10 answered in the stated format, in about 22 seconds.
- The house baseline, make.fun's own line-guess 1.0.0, scores 200,000
  on the same set (2 of 10 solved).
- Two runs of the practice set write byte-identical outputs.

The four 60–70-a-side puzzles are not solved locally: on random dense
grids of that size, line solving alone settles almost no cell and probing
barely moves, so they run out of budget. The budget keeps the whole run
inside the 60-second wall either way.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, no dependencies, no network, nothing installed.

## Submission

- **v1** — submission `01a236c2-3d55-7329-9c60-b6bacf6b01dd`, commit
  `60ba9521ff99c28ed464ba723f9611dde12f8290`. Practice score 600,000
  (6/10 solved). Results due 2026-12-25.
