// Banned-expression matching shared by the server check and the composer.
// Posteady ignores case, finds a term written without its spaces, and skips
// addresses, email addresses, @accounts and #hashtags.
const skipped = /https?:\/\/\S+|www\.\S+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|[@#][\p{L}\p{N}_.]+/gu;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pattern(term) {
  const words = term.trim().split(/\s+/u).filter(Boolean);
  return words.length ? new RegExp(words.map(escape).join('\\s*'), 'giu') : null;
}

export function findExpressions(terms, sections) {
  const patterns = terms.map((term) => [term, pattern(term)]).filter(([, re]) => re);
  const matches = [];
  let total = 0;
  for (const [section, { label = '', text = '' }] of sections.entries()) {
    if (!text) continue;
    const ignore = [...text.matchAll(skipped)].map((m) => [m.index, m.index + m[0].length]);
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
    for (const [term, re] of patterns) {
      re.lastIndex = 0;
      let retained = 0;
      for (const m of text.matchAll(re)) {
        const start = m.index,
          end = start + m[0].length;
        if (!m[0] || ignore.some(([a, b]) => start < b && end > a)) continue;
        total++;
        if (retained++ >= 500) continue;
        let line = starts.length - 1;
        while (starts[line] > start) line--;
        matches.push({ section, label, term, text: m[0], start, end, line: line + 1, column: start - starts[line] + 1 });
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
