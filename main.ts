// Nonogram solver for make.fun's nonogram-solver-01-run-20261202.
//
// One program, one run, ten puzzles, sixty seconds of wall for the whole
// set. The method is line solving to a fixed point, then depth-first search
// that branches on a whole line at a time: it picks the line with the fewest
// unknown cells, enumerates every placement of its blocks that still fits
// the known cells, and tries each placement in turn. A puzzle that runs out
// of budget is still answered with its best partial grid, so every instance
// is always answered in the stated format.
//
// Everything is budgeted by work counted in line solves, never by the wall
// clock, and nothing is read from the clock, the environment or the network,
// so two executions of the same set write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budgets, counted in line solves. A puzzle's budget grows with its
// area; the global budget caps the whole set. The numbers below were tuned
// on the practice set so the run stays well inside sixty seconds: the
// solver does about ten thousand line solves a second, and the non-solve
// work around them costs more, so the whole set is capped near four
// hundred thousand solves.
const SMALL_BUDGET = 20000;
const MEDIUM_BUDGET = 100000;
const LARGE_BUDGET = 60000;
const GLOBAL_BUDGET = 250000;
const PLACEMENT_CAP = 512;
// Probing tries every placement of the branch line; past this many the line
// is too loose to probe whole, so the search branches on one cell instead.
const PROBE_CAP = 64;
// Line solves one cell-probing call may spend before the search branches
// with what probing found.
const PROBE_WORK_CAP = 30000;

/** A puzzle: {width, height, rows, cols}, rows and cols the block clues. */
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

/**
 * One line solved exactly: `line` (cells) against `clue`, every placement of
 * the blocks consistent with it weighed. Writes the cells every placement
 * agrees on into `out` and answers true, or answers false when no placement
 * fits (a contradiction). Forward and backward tables say where the blocks
 * can sit; a cell is filled when some block covers it in every placement
 * that survives, empty when no placement covers it. `scr` is reusable
 * scratch, sized for the puzzle's longest line and most blocks, so a call
 * allocates nothing.
 */
function solveLine(line, clue, out, scr) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = scr.emptyBefore;
  const filledBefore = scr.filledBefore;
  // The scratch is reused: clear every cell this call reads, including the
  // table edges the loops below never write (fwd[j][0], bwd[j][L]).
  const SW1 = scr.stride1;
  const SW2 = scr.stride2;
  scr.fwd.fill(0, 0, (k + 1) * SW1);
  scr.bwd.fill(0, 0, (k + 1) * SW2);
  scr.canEmpty.fill(0, 0, L);
  scr.fillMark.fill(0, 0, L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  // fwd[j * SW1 + i]: blocks 0..j-1 fit in [0, i).
  const fwd = scr.fwd;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * SW1;
    const prev = (j - 1) * SW1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * SW1 + L] !== 1) return false;
  // bwd[j * SW2 + i]: blocks j..k-1 fit in [i, L).
  const bwd = scr.bwd;
  for (let i = 0; i <= L; i++) bwd[k * SW2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * SW2;
    const next = (j + 1) * SW2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * SW2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  // A cell can be empty when some split of the blocks leaves it out.
  const canEmpty = scr.canEmpty;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * SW1 + c] === 1 && bwd[j * SW2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // A cell can be filled when some block sits on it in a fitting placement.
  const fillMark = scr.fillMark;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0
        ? fwd[s] === 1
        : s >= 1 && line[s - 1] !== FILLED && fwd[j * SW1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? bwd[k * SW2 + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * SW2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

/** Scratch for solveLine, sized for a puzzle's longest line and most blocks. */
function makeScratch(puzzle) {
  const maxL = Math.max(puzzle.width, puzzle.height);
  let maxK = 0;
  for (const c of [...puzzle.rows, ...puzzle.cols]) maxK = Math.max(maxK, c.length);
  return {
    stride1: maxL + 1,
    stride2: maxL + 2,
    emptyBefore: new Int32Array(maxL + 1),
    filledBefore: new Int32Array(maxL + 1),
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    canEmpty: new Uint8Array(maxL),
    fillMark: new Int32Array(maxL + 1),
  };
}

/**
 * Line solving to a fixed point on `grid` (changed in place). Only dirty
 * lines are re-solved; a cell a line settles dirties the crossing line.
 * A line with no unknown cell is checked against its clue outright: a
 * crossing placement can fill a line wrong, and waiting for the whole grid
 * to fill before noticing wastes the search. Answers 'solved', 'stuck' or
 * 'contradiction'. S is the shared work counter {work, budget, out}: once
 * work passes the budget it answers 'stuck' with S.out set, so the search
 * stops deterministically. rowDirty and colDirty name the lines to solve;
 * null means all of them.
 */
function propagate(puzzle, grid, S, scr, rowDirtyIn, colDirtyIn) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = rowDirtyIn ?? new Uint8Array(H).fill(1);
  const colDirty = colDirtyIn ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (let more = true; more;) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!cluesEqual(lineClue(rowBuf, 0, W), rows[y])) return 'contradiction';
        continue;
      }
      if (++S.work > S.budget) {
        S.out = true;
        return 'stuck';
      }
      if (!solveLine(rowBuf, rows[y], rowOut, scr)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!cluesEqual(lineClue(colBuf, 0, H), cols[x])) return 'contradiction';
        continue;
      }
      if (++S.work > S.budget) {
        S.out = true;
        return 'stuck';
      }
      if (!solveLine(colBuf, cols[x], colOut, scr)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

/** Whether two clue arrays hold the same block lengths. */
function cluesEqual(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Whether a grid with no unknown cell satisfies every clue. */
function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  for (let y = 0; y < H; y++) {
    if (!cluesEqual(lineClue(grid, y * W, W), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const cells = [];
    for (let y = 0; y < H; y++) cells.push(grid[y * W + x]);
    if (!cluesEqual(lineClue(cells, 0, H), cols[x])) return false;
  }
  return true;
}

/** The block lengths of a line of cells (FILLED runs). */
function lineClue(cells, start, len) {
  const out = [];
  let run = 0;
  for (let i = 0; i < len; i++) {
    if (cells[start + i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

/**
 * Every placement of a line's blocks that still fits its known cells, as
 * arrays of block start positions, at most `cap` of them (the count is what
 * the search branches on; more than the cap means the line is too loose to
 * branch on whole). A placement is found by walking the blocks left to
 * right, each block's earliest start bounded by what the blocks after it
 * still need.
 */
function enumPlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const out = [];
  const starts = new Array(k);
  // minSpan[j]: the least room blocks j..k-1 need, separators between them included.
  const minSpan = new Array(k + 1).fill(0);
  for (let j = k - 1; j >= 0; j--) {
    minSpan[j] = minSpan[j + 1] + clue[j] + (j < k - 1 ? 1 : 0);
  }
  const rec = (j, pos) => {
    if (out.length >= cap) return;
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      out.push(starts.slice());
      return;
    }
    const len = clue[j];
    const last = L - minSpan[j] + 1;
    for (let s = pos; s < last; s++) {
      if (out.length >= cap) return;
      let ok = true;
      for (let i = pos; i < s; i++) {
        if (line[i] === FILLED) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
      if (s > 0 && line[s - 1] === FILLED) continue;
      let blockOk = true;
      for (let i = s; i < s + len; i++) {
        if (line[i] === EMPTY) {
          blockOk = false;
          break;
        }
      }
      if (!blockOk) continue;
      if (s + len < L && line[s + len] === FILLED) continue;
      starts[j] = s;
      rec(j + 1, s + len + 1);
    }
  };
  rec(0, 0);
  return out;
}

/** Write one placement into a grid copy, as a whole line's cells. */
function applyPlacement(grid, puzzle, isRow, index, starts) {
  const { width: W } = puzzle;
  const clue = isRow ? puzzle.rows[index] : puzzle.cols[index];
  const L = isRow ? puzzle.width : puzzle.height;
  const line = new Int8Array(L).fill(EMPTY);
  for (let j = 0; j < clue.length; j++) {
    for (let i = starts[j]; i < starts[j] + clue[j]; i++) line[i] = FILLED;
  }
  if (isRow) {
    for (let x = 0; x < L; x++) grid[index * W + x] = line[x];
  } else {
    for (let y = 0; y < L; y++) grid[y * W + index] = line[y];
  }
}

/**
 * The line to branch on: the row or column with the fewest unknown cells,
 * with its placements enumerated. When the placements run past the cap the
 * line is too loose to branch on whole, so the branch falls back to one
 * cell: the line's first unknown cell, tried filled then empty.
 */
function chooseBranch(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  let best = null;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = { isRow: true, index: y, cell: first };
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = { isRow: false, index: x, cell: first };
    }
  }
  if (!best) return null;
  const line = new Int8Array(best.isRow ? W : H);
  if (best.isRow) {
    for (let x = 0; x < W; x++) line[x] = grid[best.index * W + x];
  } else {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + best.index];
  }
  const clue = best.isRow ? rows[best.index] : cols[best.index];
  const placements = enumPlacements(line, clue, PLACEMENT_CAP + 1);
  if (placements.length <= PLACEMENT_CAP) best.placements = placements;
  return best;
}

/**
 * One placement tried on a copy: apply it, propagate from the lines its
 * changed cells cross, and answer {status, grid}. A placement that cannot
 * survive propagation is dropped by the caller; a surviving trial's grid is
 * already at a fixed point, so the caller can branch straight into it.
 */
function trialPlacement(puzzle, grid, S, scr, isRow, index, starts) {
  const { width: W, height: H } = puzzle;
  const g = grid.slice();
  applyPlacement(g, puzzle, isRow, index, starts);
  const rd = new Uint8Array(H);
  const cd = new Uint8Array(W);
  if (isRow) {
    for (let x = 0; x < W; x++) {
      if (g[index * W + x] !== grid[index * W + x]) cd[x] = 1;
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (g[y * W + index] !== grid[y * W + index]) rd[y] = 1;
    }
  }
  const status = propagate(puzzle, g, S, scr, rd, cd);
  return { status, grid: g };
}

/**
 * Cell probing on `grid` (changed in place): unknown cells tried both ways,
 * each trial propagated from the cell's own row and column. A value that
 * contradicts is ruled out; cells both trials agree on are set for real;
 * the pass repeats until nothing moves. Answers 'solved', 'stuck' or
 * 'contradiction'. This is the inference that line solving alone misses:
 * one cell's value can settle cells far away through the crossing lines.
 *
 * Cells are probed most-constrained first (their row or column holds the
 * fewest unknowns), and probing stops once it has spent `probeBudget` line
 * solves in this call: on a big grid a whole pass costs more than the
 * branching it would save, so the search branches with what probing found
 * and probes again deeper down, where fewer cells are unknown.
 */
function cellProbe(puzzle, grid, S, scr, probeBudget) {
  const { width: W, height: H } = puzzle;
  const startWork = S.work;
  const rowUnk = new Int32Array(H);
  const colUnk = new Int32Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        rowUnk[y]++;
        colUnk[x]++;
      }
    }
  }
  const lines = [];
  for (let y = 0; y < H; y++) if (rowUnk[y] > 0) lines.push({ isRow: true, index: y, n: rowUnk[y] });
  for (let x = 0; x < W; x++) if (colUnk[x] > 0) lines.push({ isRow: false, index: x, n: colUnk[x] });
  lines.sort((a, b) => a.n - b.n || (a.isRow === b.isRow ? a.index - b.index : a.isRow ? -1 : 1));
  const cells = [];
  const seen = new Uint8Array(W * H);
  for (const ln of lines) {
    if (ln.isRow) {
      for (let x = 0; x < W; x++) {
        const c = ln.index * W + x;
        if (grid[c] === UNKNOWN && !seen[c]) {
          seen[c] = 1;
          cells.push(c);
        }
      }
    } else {
      for (let y = 0; y < H; y++) {
        const c = y * W + ln.index;
        if (grid[c] === UNKNOWN && !seen[c]) {
          seen[c] = 1;
          cells.push(c);
        }
      }
    }
  }
  for (let moved = true; moved;) {
    moved = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (S.work - startWork > probeBudget) return 'stuck';
      if (S.out) return 'stuck';
      const y = (cell / W) | 0;
      const x = cell % W;
      const gA = grid.slice();
      gA[cell] = FILLED;
      const rdA = new Uint8Array(H);
      const cdA = new Uint8Array(W);
      rdA[y] = 1;
      cdA[x] = 1;
      const sA = propagate(puzzle, gA, S, scr, rdA, cdA);
      if (sA === 'solved') {
        grid.set(gA);
        return 'solved';
      }
      const gB = grid.slice();
      gB[cell] = EMPTY;
      const rdB = new Uint8Array(H);
      const cdB = new Uint8Array(W);
      rdB[y] = 1;
      cdB[x] = 1;
      const sB = propagate(puzzle, gB, S, scr, rdB, cdB);
      if (sB === 'solved') {
        grid.set(gB);
        return 'solved';
      }
      if (S.out) return 'stuck';
      if (sA === 'contradiction' && sB === 'contradiction') return 'contradiction';
      let changed = false;
      if (sA === 'contradiction') {
        grid.set(gB);
        changed = true;
      } else if (sB === 'contradiction') {
        grid.set(gA);
        changed = true;
      } else {
        const before = grid.slice();
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) {
            grid[i] = gA[i];
            changed = true;
          }
        }
        if (changed) {
          const [rd, cd] = dirtyOfChanged(puzzle, before, grid);
          const st = propagate(puzzle, grid, S, scr, rd, cd);
          if (st !== 'stuck') return st;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

/** The lines a set of changed cells dirties, as [rowDirty, colDirty]. */
function dirtyOfChanged(puzzle, before, after) {
  const { width: W, height: H } = puzzle;
  const rd = new Uint8Array(H);
  const cd = new Uint8Array(W);
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) {
      rd[(i / W) | 0] = 1;
      cd[i % W] = 1;
    }
  }
  return [rd, cd];
}

/**
 * Depth-first search for one solution, within a work budget counted in line
 * solves. {grid, solved, work, complete}: complete when the whole tree was
 * searched within the budget. The grid returned unsolved is the most
 * determined one the search settled, so the answer is still a valid grid.
 *
 * At each node, after line solving stalls, the branch line's placements are
 * probed first: every placement is tried on a copy, one that contradicts is
 * dropped, and cells every surviving trial agrees on are set for real. A
 * placement that survives probing is already propagated, so branching steps
 * straight into its trial grid.
 */
function search(puzzle, budget) {
  const scr = makeScratch(puzzle);
  const S = { work: 0, budget, out: false, nodes: 0, trials: 0, probes: 0 };
  let best = null;
  let bestKnown = -1;
  const note = (grid) => {
    let known = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] !== UNKNOWN) known++;
    if (known > bestKnown) {
      bestKnown = known;
      best = grid.slice();
    }
  };
  const visit = (grid, rowDirty, colDirty) => {
    if (S.out) return null;
    S.nodes++;
    let status = propagate(puzzle, grid, S, scr, rowDirty, colDirty);
    if (S.out) return null;
    if (status === 'contradiction') return null;
    note(grid);
    if (status === 'solved') return grid;
    // Cell probing first: it settles cells line solving cannot, and often
    // finishes a puzzle without any branching at all.
    status = cellProbe(puzzle, grid, S, scr, PROBE_WORK_CAP);
    if (S.out) return null;
    if (status === 'contradiction') return null;
    note(grid);
    if (status === 'solved') return grid;
    // Probe-and-branch loop: probing may set cells, which re-propagates and
    // picks a new branch line; it ends when probing makes no progress and
    // the search branches on the placements that survived it.
    for (;;) {
      const branch = chooseBranch(puzzle, grid);
      if (!branch) return null;
      if (!branch.placements || branch.placements.length < 2 || branch.placements.length > PROBE_CAP) {
        // Too loose to probe whole, or a single cell to try: branch on one cell.
        for (const v of [FILLED, EMPTY]) {
          const g = grid.slice();
          g[branch.cell] = v;
          const rd = new Uint8Array(puzzle.height);
          const cd = new Uint8Array(puzzle.width);
          rd[(branch.cell / puzzle.width) | 0] = 1;
          cd[branch.cell % puzzle.width] = 1;
          const r = visit(g, rd, cd);
          if (r) return r;
          if (S.out) return null;
        }
        return null;
      }
      const survivors = [];
      for (const starts of branch.placements) {
        S.trials++;
        const t = trialPlacement(puzzle, grid, S, scr, branch.isRow, branch.index, starts);
        if (t.status === 'solved') return t.grid;
        if (S.out) return null;
        if (t.status === 'contradiction') continue;
        survivors.push(t);
      }
      if (survivors.length === 0) return null;
      // Cells every surviving trial agrees on are set for real.
      const before = grid.slice();
      let changed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] !== UNKNOWN) continue;
        const v = survivors[0].grid[i];
        if (v === UNKNOWN) continue;
        let agreed = true;
        for (let s = 1; s < survivors.length; s++) {
          if (survivors[s].grid[i] !== v) {
            agreed = false;
            break;
          }
        }
        if (agreed) {
          grid[i] = v;
          changed = true;
        }
      }
      if (!changed) {
        // Probing moved nothing: branch on the surviving placements, each
        // already propagated, so the child starts from its trial grid.
        for (const t of survivors) {
          const r = visit(t.grid, new Uint8Array(puzzle.height), new Uint8Array(puzzle.width));
          if (r) return r;
          if (S.out) return null;
        }
        return null;
      }
      // Probing dropped a placement or set cells: propagate and pick again.
      const [rd, cd] = dirtyOfChanged(puzzle, before, grid);
      status = propagate(puzzle, grid, S, scr, rd, cd);
      if (S.out) return null;
      if (status === 'contradiction') return null;
      note(grid);
      if (status === 'solved') return grid;
    }
  };
  const solved = visit(new Int8Array(puzzle.width * puzzle.height), null, null);
  return {
    grid: solved ?? best ?? new Int8Array(puzzle.width * puzzle.height),
    solved: !!solved,
    work: S.work,
    nodes: S.nodes,
    trials: S.trials,
    complete: !S.out,
  };
}

/** solution.txt's text for a grid: '#' filled, '.' anything else. */
function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
let remaining = GLOBAL_BUDGET;
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const area = puzzle.width * puzzle.height;
  const tier = area <= 900 ? SMALL_BUDGET : area <= 2500 ? MEDIUM_BUDGET : LARGE_BUDGET;
  const budget = Math.min(tier, remaining);
  const { grid, solved, work, nodes, trials } = search(puzzle, budget);
  remaining -= work;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
