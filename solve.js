// diff-speed-01: a fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly make.fun's own patch of { old, new } as one JSON
// string: the header line, then one hunk per change run, each line prefixed
// with = (kept), - (deleted) or + (inserted), with up to 3 kept lines of
// context around each run. Lines are cut after every \n; a last line without
// \n is a line too, written with a newline and a following % line. Identical
// texts are the header alone.
//
// How it works, in its own words:
//   * Lines are interned: every distinct line becomes a small integer, so the
//     search compares integers instead of strings. The two texts share one
//     numbering, except a last line without a newline, which can only equal
//     another last line without a newline, so those live in their own numbering.
//     The numbering keys on a flat copy of each line, which the map reads faster
//     than the slices split() returns.
//   * The common prefix and suffix are trimmed on the integers.
//   * An upper bound U on the edit distance is built first, from lines that
//     occur exactly once in the new text: those are anchors, their longest
//     increasing run in the old text's order is a skeleton of kept lines, and
//     each gap between anchors is priced by its own exact Myers distance. The
//     skeleton plus the gap prices is a valid edit script, so U is never below
//     the true distance (on the practice set it equals it).
//   * Between the trimmed ends, Myers's greedy search: for d = 0, 1, 2, ...
//     edits, each diagonal k = x - y keeps the furthest x a path of d edits
//     reaches. A step is one old line past the (d-1) point on k-1 (a deletion)
//     or one new line past the (d-1) point on k+1 (an insertion), whichever
//     reaches further into the old text, the deletion when both reach one
//     point; a move past either text's end is no candidate. From there the
//     path follows every run of lines equal in both as far as it goes. The
//     first path to reach both ends is the script. Only diagonals that can
//     still reach the final diagonal k* = N - M within the remaining edits
//     are walked: |k - k*| <= U - d. A path that ends at both texts must stay
//     inside that band, so the band changes no furthest point it can reach,
//     and the search still finds the same script. The search keeps its history
//     in one flat triangular array of furthest-x values, so the script is
//     rebuilt by walking back from the end, re-deciding each step the same way.
//     If the banded search runs past U without reaching the end, U was too
//     small, and the search is rerun without the band; the rebuilt script is
//     checked to be a valid script of the found length, and a failure there
//     also falls back to the unbanded search.
//   * The patch is rendered from the script's runs: change runs group, hunks
//     merge runs at most 6 kept lines apart, each hunk shows up to 3 kept
//     lines before and after.
//
// Dependency-free, ES module, Node 22. Nothing is read from anywhere else.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** How far the banded search may run before the bound is judged too small. */
const MAX_BANDED_U = 8000;

/** Count a text's lines without building them: newlines, plus one when a non-empty text ends bare. */
function countLines(text) {
  let n = 0;
  let at = -1;
  while ((at = text.indexOf('\n', at + 1)) !== -1) n++;
  if (text.length > 0 && text.charCodeAt(text.length - 1) !== 10) n++;
  return n;
}

/**
 * A text's lines as integers, plus the line strings for rendering.
 * lines[i] is the i-th line without its \n; bare says the last line has none.
 * A mid line (one with a \n) and a bare last line never share an id, even
 * with the same content, because the reference counts them as different lines.
 * The map is keyed on a flat copy of each line: split() hands back slices,
 * and the map reads a flat string faster than a slice.
 */
function intern(text, midMap, bareMap, nextId) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  const n = last + (bare ? 1 : 0);
  const ids = new Int32Array(n);
  const lines = new Array(n);
  let next = nextId.value;
  const midEnd = bare ? n - 1 : n;
  for (let i = 0; i < midEnd; i++) {
    const s = parts[i] + '';
    lines[i] = parts[i];
    let id = midMap.get(s);
    if (id === undefined) {
      id = next++;
      midMap.set(s, id);
    }
    ids[i] = id;
  }
  if (bare && n > 0) {
    // The last line has no newline: it can only equal another bare last line.
    const i = n - 1;
    const s = parts[i] + '';
    lines[i] = parts[i];
    let id = bareMap.get(s);
    if (id === undefined) {
      id = next++;
      bareMap.set(s, id);
    }
    ids[i] = id;
  }
  nextId.value = next;
  return { ids, lines, bare, n };
}

/**
 * The exact edit distance of A[a0..a1) into B[b0..b1), by the same greedy rule
 * as the main search but keeping only two rows, since only the distance is
 * wanted. scratch holds two Int32Arrays, grown as the gaps need them.
 */
function tinyDist(A, a0, a1, B, b0, b1, scratch) {
  const N = a1 - a0;
  const M = b1 - b0;
  if (N === 0) return M;
  if (M === 0) return N;
  const span = N + M;
  if (scratch.v0 === null || scratch.v0.length < 2 * span + 5) {
    scratch.v0 = new Int32Array(2 * span + 5);
    scratch.v1 = new Int32Array(2 * span + 5);
  }
  let prev = scratch.v0;
  let cur = scratch.v1;
  const off = span + 2;
  let x = -1;
  const lim0 = N < M ? N : M;
  while (x + 1 < lim0 && A[a0 + x + 1] === B[b0 + x + 1]) x++;
  if (x === N - 1 && x === M - 1) return 0;
  prev[off] = x;
  for (let d = 1; d <= span; d++) {
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      const down = j > 0 ? prev[off + k - 1] : -1e9;
      const up = j < d ? prev[off + k + 1] : -1e9;
      const canDel = down > -1e9 && down + 1 < N;
      const canIns = up > -1e9 && up - k < M;
      if (!canDel && !canIns) {
        cur[off + k] = -1e9;
        continue;
      }
      const byDel = canDel ? down + 1 : -2;
      const byIns = canIns ? up : -2;
      let xv = byDel >= byIns ? down + 1 : up;
      const lim = N < M + k ? N : M + k;
      while (xv + 1 < lim && A[a0 + xv + 1] === B[b0 + xv + 1 - k]) xv++;
      cur[off + k] = xv;
      if (xv === N - 1 && xv - k === M - 1) return d;
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return span;
}

/**
 * An upper bound on the edit distance of the interned slices A and B, never
 * below the true distance. Lines occurring exactly once in B are anchors; the
 * longest increasing run of their B positions in A's order is a skeleton of
 * kept lines, and each gap between anchors is priced by its own exact
 * distance. The skeleton plus the gap prices is a valid edit script.
 * K is the count of distinct line ids; scratch is tinyDist's scratch.
 */
function anchorUpperBound(A, B, K, scratch) {
  const N = A.length;
  const M = B.length;
  const cnt = new Int32Array(K);
  for (let j = 0; j < M; j++) cnt[B[j]]++;
  const pos = new Int32Array(K).fill(-1);
  for (let j = 0; j < M; j++) if (cnt[B[j]] === 1) pos[B[j]] = j;
  // The B positions of unique-in-B lines, in A's order, with their A index.
  const seq = new Int32Array(N);
  const seqA = new Int32Array(N);
  let n = 0;
  for (let i = 0; i < N; i++) {
    const p = pos[A[i]];
    if (p >= 0) {
      seq[n] = p;
      seqA[n] = i;
      n++;
    }
  }
  // The longest strictly increasing run, by patience piles, with its links.
  const tails = new Int32Array(n);
  const tailIdx = new Int32Array(n);
  const prev = new Int32Array(n).fill(-1);
  let nTails = 0;
  for (let i = 0; i < n; i++) {
    const v = seq[i];
    let lo = 0;
    let hi = nTails;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo === nTails) nTails++;
    tails[lo] = v;
    tailIdx[lo] = i;
    if (lo > 0) prev[i] = tailIdx[lo - 1];
  }
  // The anchors in order (as two flat arrays), then the price of every gap
  // between them, the last gap ending at the texts' ends.
  const anchorA = new Int32Array(nTails);
  const anchorB = new Int32Array(nTails);
  let nAnchors = 0;
  let cur = nTails > 0 ? tailIdx[nTails - 1] : -1;
  while (cur >= 0) {
    anchorA[nAnchors] = seqA[cur];
    anchorB[nAnchors] = seq[cur];
    nAnchors++;
    cur = prev[cur];
  }
  // The anchors were collected last-to-first; walk them first-to-last.
  let U = 0;
  let pa = -1;
  let pb = -1;
  for (let ai = nAnchors - 1; ai >= -1; ai--) {
    const a = ai >= 0 ? anchorA[ai] : N;
    const b = ai >= 0 ? anchorB[ai] : M;
    const la = a - pa - 1;
    const lb = b - pb - 1;
    if (la !== 0 || lb !== 0) {
      let same = la === lb;
      if (same) {
        for (let t = 0; t < la; t++) {
          if (A[pa + 1 + t] !== B[pb + 1 + t]) {
            same = false;
            break;
          }
        }
      }
      if (!same) U += tinyDist(A, pa + 1, a, B, pb + 1, b, scratch);
    }
    pa = a;
    pb = b;
  }
  return U;
}

/**
 * The edit script of the middle slices as { runs, D }, by the greedy rule in
 * the header comment. A and B are the interned middle slices. When U is a
 * number, only diagonals that can still reach the final diagonal within the
 * remaining edits are walked; the search returns null when it runs past U
 * without reaching the end. histBox is this case's scratch for the history.
 */
function editRuns(A, B, U, histBox) {
  const N = A.length;
  const M = B.length;
  if (N === 0) return M === 0 ? { runs: [], D: 0 } : { runs: [{ kind: INSERT, count: M }], D: M };
  if (M === 0) return { runs: [{ kind: DELETE, count: N }], D: N };

  // History: row d starts at d*(d+1)/2 and holds d+1 entries, one per diagonal
  // k = -d, -d+2, ..., d, at index (k+d)/2. An entry holds x+2 for the furthest
  // old line reached on that diagonal (x = -1 stores as 1); 0 means the
  // diagonal holds no path. Uint16 when every value fits, else Int32.
  const HistArray = N < 65534 ? Uint16Array : Int32Array;
  const banded = U !== undefined;
  const need = banded ? ((U + 1) * (U + 2)) / 2 + 16 : 525312;
  let hist = histBox.hist;
  if (!(hist instanceof HistArray) || hist.length < need) {
    hist = new HistArray(Math.max(need, 525312));
    histBox.hist = hist;
  }

  const kStar = N - M;
  const Nm1 = N - 1;
  const Mm1 = M - 1;

  // d = 0: the snake from before both texts' first lines.
  let x = -1;
  const lim0 = N < M ? N : M;
  while (x + 1 < lim0 && A[x + 1] === B[x + 1]) x++;
  hist[0] = x + 2;
  if (x === Nm1 && x === Mm1) return { runs: [], D: 0 };

  let prevOff = 0; // row d-1 starts here
  let D = -1;
  let kEnd = 0;
  const maxD = banded ? U : N + M;
  for (let d = 1; d <= maxD; d++) {
    const curOff = prevOff + d; // row d starts here (row d-1 holds d entries)
    if (!banded && curOff + d + 1 > hist.length) {
      let len = hist.length;
      while (len < curOff + d + 1 + 1024) len *= 2;
      const next = new HistArray(len);
      next.set(hist);
      hist = next;
      histBox.hist = hist;
    }
    // The band: diagonals that can still reach k* within U - d edits.
    // k in [max(-d, kStar-(U-d)), min(d, kStar+(U-d))], and j = (k+d)/2.
    let jLo = 0;
    let jHi = d;
    if (banded) {
      jLo = Math.ceil((kStar - U + 2 * d) / 2);
      if (jLo < 0) jLo = 0;
      jHi = Math.floor((kStar + U) / 2);
      if (jHi > d) jHi = d;
      if (jLo > jHi) {
        prevOff = curOff;
        continue;
      }
    }
    // Only diagonal k* can reach both ends, at j = (k*+d)/2 when the parity fits.
    const jStar = ((kStar + d) & 1) === 0 ? (kStar + d) / 2 : -1;
    // sIns of one diagonal is sDel of the next: carry it across the row.
    let carry = jLo > 0 ? hist[prevOff + jLo - 1] : 0;
    let found = false;
    for (let j = jLo; j <= jHi; j++) {
      const k = 2 * j - d;
      const sDel = carry;
      const sIns = j < d ? hist[prevOff + j] : 0;
      carry = sIns;
      // A deletion is a candidate when its path exists and one more old line
      // is left; an insertion when its path exists and one more new line is
      // left (its new position after the move is sIns - 2 - k).
      const canDel = sDel !== 0 && sDel - 1 < N;
      const canIns = sIns !== 0 && sIns - k - 2 < M;
      if (!canDel && !canIns) {
        hist[curOff + j] = 0;
        continue;
      }
      // Furthest into the old text wins; the deletion wins a tie.
      const byDel = canDel ? sDel - 1 : -2;
      const byIns = canIns ? sIns - 2 : -2;
      x = byDel >= byIns ? sDel - 1 : sIns - 2;
      // The snake: while the next lines match, take them. y = x - k, so the
      // next new line is within reach exactly while x + 1 < M + k.
      const lim = N < M + k ? N : M + k;
      while (x + 1 < lim && A[x + 1] === B[x + 1 - k]) x++;
      hist[curOff + j] = x + 2;
      if (j === jStar && x === Nm1) {
        D = d;
        kEnd = k;
        found = true;
        break;
      }
    }
    if (found) break;
    prevOff = curOff;
  }
  if (D < 0) return null;

  // Walk back from the end, re-deciding each step the way the search did.
  const rev = [];
  let d = D;
  let k = kEnd;
  x = hist[(D * (D + 1)) / 2 + (kEnd + D) / 2] - 2;
  while (d > 0) {
    const off = ((d - 1) * d) / 2;
    const j = (k + d) / 2;
    const sDel = j > 0 ? hist[off + j - 1] : 0;
    const sIns = j < d ? hist[off + j] : 0;
    const canDel = sDel !== 0 && sDel - 1 < N;
    const canIns = sIns !== 0 && sIns - k - 2 < M;
    const byDel = canDel ? sDel - 1 : -2;
    const byIns = canIns ? sIns - 2 : -2;
    let xMove;
    let kind;
    let prevK;
    if (byDel >= byIns) {
      xMove = sDel - 1;
      kind = DELETE;
      prevK = k - 1;
    } else {
      xMove = sIns - 2;
      kind = INSERT;
      prevK = k + 1;
    }
    const snake = x - xMove;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind, count: 1 });
    x = kind === DELETE ? sDel - 2 : sIns - 2;
    k = prevK;
    d--;
  }
  if (x + 1 > 0) rev.push({ kind: KEEP, count: x + 1 });

  // Reverse into forward order, merging runs of one kind that touch.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return { runs, D };
}

/** Whether runs is a valid script of length D turning A into B. */
function verifyRuns(runs, A, B, D) {
  let o = 0;
  let p = 0;
  let edits = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      for (let t = 0; t < r.count; t++) {
        if (o >= A.length || p >= B.length || A[o] !== B[p]) return false;
        o++;
        p++;
      }
    } else if (r.kind === DELETE) {
      o += r.count;
      edits += r.count;
    } else {
      p += r.count;
      edits += r.count;
    }
  }
  return o === A.length && p === B.length && edits === D;
}

/** One rendered line: its op, the line, a newline, and % on its own line when the line had none. */
function pushLine(out, op, lines, i, bare) {
  out.push(op, lines[i]);
  if (bare && i === lines.length - 1) out.push('\n%\n');
  else out.push('\n');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Identical texts are the header alone.
  if (oldText === newText) {
    const n = countLines(oldText);
    return `${FORMAT} old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }

  const midMap = new Map();
  const bareMap = new Map();
  const nextId = { value: 0 };
  const a = intern(oldText, midMap, bareMap, nextId);
  const b = intern(newText, midMap, bareMap, nextId);
  const A = a.ids;
  const B = b.ids;
  const N = a.n;
  const M = b.n;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < N && prefix < M && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < N - prefix && suffix < M - prefix && A[N - 1 - suffix] === B[M - 1 - suffix]) suffix++;

  const midA = A.subarray(prefix, N - suffix);
  const midB = B.subarray(prefix, M - suffix);
  const scratch = { v0: null, v1: null };
  // The history buffer is scratch for this case alone: nothing is kept from
  // one case to the next, so each answer stands on its own input.
  const histBox = {};
  let U = anchorUpperBound(midA, midB, nextId.value, scratch);
  let found = U <= MAX_BANDED_U ? editRuns(midA, midB, U, histBox) : null;
  if (found !== null && !verifyRuns(found.runs, midA, midB, found.D)) found = null;
  if (found === null) found = editRuns(midA, midB, undefined, histBox);

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...found.runs);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${N} new=${M} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, N - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(out, '=', a.lines, at, a.bare);
      for (let i = 0; i < c.dels; i++) pushLine(out, '-', a.lines, c.o + i, a.bare);
      for (let i = 0; i < c.ins; i++) pushLine(out, '+', b.lines, c.p + i, b.bare);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, '=', a.lines, at, a.bare);
  }
  return out.join('');
}
