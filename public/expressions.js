// Banned-expression matching shared by the server check and the composer.
// Posteady ignores case, finds a term written without its spaces, and skips
// addresses, email addresses, @accounts and #hashtags.
// The email local part starts only at a run boundary and is capped, so a long run of letters is
// scanned once instead of once from every position.
const skipped =
  /https?:\/\/\S+|www\.\S+|(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|[@#][\p{L}\p{N}_.]+/gu;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pattern(term) {
  const words = term.trim().split(/\s+/u).filter(Boolean);
  return words.length ? new RegExp(words.map(escape).join('\\s*'), 'giu') : null;
}

// Addresses, email addresses, @accounts and #hashtags, as [start, end) ranges in order.
export const skipRanges = (text) => [...text.matchAll(skipped)].map((m) => [m.index, m.index + m[0].length]);

export function findExpressions(terms, sections) {
  const patterns = terms.map((term) => [term, pattern(term)]).filter(([, re]) => re);
  const matches = [];
  let total = 0;
  for (const [section, { label = '', text = '' }] of sections.entries()) {
    if (!text) continue;
    const ignore = skipRanges(text);
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
    for (const [term, re] of patterns) {
      re.lastIndex = 0;
      let retained = 0,
        skip = 0;
      for (const m of text.matchAll(re)) {
        const start = m.index,
          end = start + m[0].length;
        // Matches and skipped ranges are both in order, so one pointer walks the ranges.
        while (skip < ignore.length && ignore[skip][1] <= start) skip++;
        if (!m[0] || (skip < ignore.length && ignore[skip][0] < end)) continue;
        total++;
        if (retained++ >= 500) continue;
        let lo = 0,
          hi = starts.length;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (starts[mid] <= start) lo = mid;
          else hi = mid;
        }
        matches.push({ section, label, term, text: m[0], start, end, line: lo + 1, column: start - starts[lo] + 1 });
      }
    }
  }
  matches.sort((a, b) => a.section - b.section || a.start - b.start || b.end - a.end);
  if (matches.length > 500) matches.length = 500;
  return { matches, total };
}

export function excerpt(text, match, around = 16) {
  const from = Math.max(0, match.start - around),
    to = Math.min(text.length, match.end + around);
  return (from ? '…' : '') + text.slice(from, to).replace(/\s+/gu, ' ') + (to < text.length ? '…' : '');
}
