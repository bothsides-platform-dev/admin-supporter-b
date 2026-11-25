import { skipRanges } from './expressions.js';

// Proper-noun corrections shared by AI generation, transcription and the settings screen.
// Posteady writes the official spelling and replaces listed wrong spellings in AI results.
// Matching is exact, so a common word in another case is not rewritten, and links, email
// addresses, @accounts and #hashtags are left as written.
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const sameName = (a, b) =>
  a.trim().normalize('NFC').toLocaleLowerCase() === b.trim().normalize('NFC').toLocaleLowerCase();

export function officialFor(noun, language) {
  return noun.languages?.find((l) => sameName(l.language, language || ''))?.official || noun.official;
}

// Each official spelling maps to itself, so text that is already correct is left alone even when
// it contains a wrong spelling. Longer spellings are tried first at each position.
export function nameFixes(nouns = [], language = '') {
  const fixes = new Map();
  for (const noun of nouns) {
    const official = officialFor(noun, language);
    for (const wrong of noun.wrong ?? []) fixes.set(wrong, official);
    if (official !== noun.official) fixes.set(noun.official, official);
  }
  for (const noun of nouns) fixes.set(officialFor(noun, language), officialFor(noun, language));
  const keys = [...fixes.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!keys.some((k) => fixes.get(k) !== k)) return null;
  return { pattern: new RegExp(keys.map(escape).join('|'), 'gu'), fixes };
}

export function correctText(text, rule) {
  if (!rule || typeof text !== 'string' || !text) return text;
  const skip = skipRanges(text);
  let k = 0;
  return text.replace(rule.pattern, (m, offset) => {
    while (k < skip.length && skip[k][1] <= offset) k++;
    if (k < skip.length && skip[k][0] < offset + m.length) return m;
    return rule.fixes.get(m) ?? m;
  });
}

const deep = (value, rule) =>
  typeof value === 'string'
    ? correctText(value, rule)
    : Array.isArray(value)
      ? value.map((v) => deep(v, rule))
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v, rule)]))
        : value;

// AI results are often JSON. Only string values are corrected, so keys and syntax stay intact.
export function correctContent(content, rule) {
  if (!rule) return content;
  const stripped = content.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/giu, '');
  if (/^[[{]/u.test(stripped))
    try {
      return JSON.stringify(deep(JSON.parse(stripped), rule));
    } catch {}
  return correctText(content, rule);
}
