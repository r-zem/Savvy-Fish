// Optimal String Alignment distance (Damerau-Levenshtein restricted to
// adjacent transpositions). Catches single-character typos and swaps:
// "gogle" -> "google" (1 insert), "googel" -> "google" (1 transposition).
//
// We run this on the *skeleton* of a domain, so visual substitutions
// (paypa1 -> paypal, pаypal -> paypal) are already collapsed before we measure
// distance — meaning a tiny threshold (<=1 on tokens) stays both sensitive and
// precise.

/**
 * Returns the edit distance, but stops and returns `cap + 1` as soon as the
 * best possible distance is known to exceed `cap` (cheap rejection of the
 * many brand comparisons that are nowhere close).
 */
export function osaDistance(a: string, b: string, cap = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;

  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev2 = new Array<number>(n + 1);
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0]!;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(
        prev[j]! + 1, // deletion
        curr[j - 1]! + 1, // insertion
        prev[j - 1]! + cost, // substitution
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        v = Math.min(v, prev2[j - 2]! + 1); // transposition
      }
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > cap) return cap + 1;
    [prev2, prev, curr] = [prev, curr, prev2];
  }
  return prev[n]!;
}
