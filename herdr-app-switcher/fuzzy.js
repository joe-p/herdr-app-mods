// Fuzzy matching for the repo switcher: a case-insensitive subsequence match
// with word-boundary, camelCase and adjacency bonuses, in the spirit of fzf.
// Pure JS with no host calls, so it can be tested outside Herdr (`bun test`).

const SEPARATORS = new Set(["/", "\\", "-", "_", ".", " ", ":", "|", "@", "+", "~"]);

// Weights. Per matched character 16, plus bonuses; gaps cost a little so the
// tightest fit wins; long text is a light tie-breaker against short text.
const W = {
  match: 16,
  consecutive: 8,
  boundary: 14,
  camel: 10,
  first: 16,
  gap: -2,
  gapCap: 8,
  exact: 18,
  exactBoundary: 12,
  length: 0.08,
};

const isUpper = (c) => c >= "A" && c <= "Z";
const isLower = (c) => c >= "a" && c <= "z";
const isDigit = (c) => c >= "0" && c <= "9";

/** Bonus for the character at `i` being somewhere a word starts. */
function charBonus(text, i) {
  if (i === 0) return W.first;
  const prev = text[i - 1];
  if (SEPARATORS.has(prev)) return W.boundary;
  const cur = text[i];
  if ((isLower(prev) || isDigit(prev)) && isUpper(cur)) return W.camel;
  return 0;
}

/** Earliest positions matching every term character in order, or null. */
function forward(hay, needle, from) {
  const pos = [];
  let at = from;
  for (let k = 0; k < needle.length; k++) {
    const found = hay.indexOf(needle[k], at);
    if (found < 0) return null;
    pos.push(found);
    at = found + 1;
  }
  return pos;
}

/** Latest positions matching backwards from `end`, then shifted as early as they go.
 *  This finds tight matches that forward-first does not, e.g. "app" in "app-switcher". */
function backward(hay, needle, end) {
  const pos = new Array(needle.length);
  let at = end;
  for (let k = needle.length - 1; k >= 0; k--) {
    const found = hay.lastIndexOf(needle[k], at);
    if (found < 0) return null;
    pos[k] = found;
    at = found - 1;
  }
  return pos;
}

function scorePositions(hay, raw, needle, pos) {
  let score = 0;
  for (let k = 0; k < pos.length; k++) {
    const i = pos[k];
    score += W.match + charBonus(raw, i);
    if (k > 0) {
      const gap = i - pos[k - 1] - 1;
      score += gap === 0 ? W.consecutive : W.gap * Math.min(gap, W.gapCap);
    }
  }
  const at = hay.indexOf(needle);
  if (at >= 0) score += W.exact + (at === 0 || SEPARATORS.has(hay[at - 1]) ? W.exactBoundary : 0);
  return score - hay.length * W.length;
}

/**
 * Match one whitespace-free term against one lowercased string.
 * Returns the best `{ score, positions }`, or null when the term is not a subsequence.
 */
export function matchTerm(term, text) {
  if (!term) return { score: 0, positions: [] };
  const hay = text.toLowerCase();
  // Positions come from the lowercased text, but bonuses read the original: a
  // camelCase start only exists there. They share indices unless lowering
  // changed the length (rare, non-ASCII), in which case case bonuses are moot.
  const raw = hay.length === text.length ? text : hay;
  const needle = term.toLowerCase();
  const candidates = [];
  const fwd = forward(hay, needle, 0);
  if (fwd) candidates.push(fwd);
  const bwd = backward(hay, needle, hay.length - 1);
  if (bwd) {
    // Re-run forward from the first find to tighten the tail.
    const f2 = forward(hay, needle, bwd[0]);
    candidates.push(f2 ?? bwd);
    candidates.push(bwd);
  }
  let best = null;
  for (const pos of candidates) {
    const score = scorePositions(hay, raw, needle, pos);
    if (!best || score > best.score) best = { score, positions: pos };
  }
  return best;
}

/**
 * Rank a repo against a query: `primary` is the repo name (what gets highlighted),
 * `secondary` its relative path (so a query can match either, and a name hit counts more).
 * Any whitespace separates independent terms, all of which must match.
 * Returns `{ score, highlights }` (sorted character offsets into `primary`), or null.
 */
export function rank(query, primary, secondary) {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return { score: 0, highlights: [] };
  let score = 0;
  const highlights = [];
  for (const term of terms) {
    const name = matchTerm(term, primary);
    const path = secondary === primary ? null : matchTerm(term, secondary);
    if (!name && !path) return null;
    if (name) {
      score += name.score * 1.3;
      highlights.push(...name.positions);
    }
    if (path) score += path.score;
  }
  const unique = [...new Set(highlights)].sort((a, b) => a - b);
  return { score, highlights: unique };
}

/** True when any term matches only through the path — used to dim the row's name. */
export function matchesNameOnly(query, primary) {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => matchTerm(term, primary));
}
