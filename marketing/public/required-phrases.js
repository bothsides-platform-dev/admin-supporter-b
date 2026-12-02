// Required phrases are placed whole. When a position fills up, the editor checks the draft
// against the same rules and can show every phrase that still needs attention.
import { sameName } from './brand-rules.js';

export const phrasePlaces = {
  cover: '표지',
  closing: '마무리',
  every: '모든 장',
  any: '아무 곳',
  caption: '캡션',
};
// Text drafts and card bodies wrap near this length; a fuller card shrinks its text.
export const slideRoom = 270;
export const footerLimit = 200;
export const sceneLimit = 16;
export const sceneTextLimit = 200;
export const sceneLineLimit = 12;

export const phraseText = (p, language) =>
  p.languages?.find((l) => sameName(l.language, language || ''))?.text || p.text;
const variants = (p) => [p.text, ...(p.languages ?? []).map((l) => l.text)].filter(Boolean);
const contains = (text, p) => variants(p).some((v) => (text ?? '').includes(v));
const joinLines = (...parts) => parts.filter(Boolean).join('\n');

// Use the same line breaks when placing text and drawing it. The card footer has 916 px
// at 24 px, and the scene SVG uses 17 em per row. Keep grapheme clusters together.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const em = (character) => /^[\x20-\x7e]+$/.test(character) ? 0.57 : 1;
function displayLines(text, width) {
  const lines = [];
  let offset = 0;
  for (const paragraph of text.split('\n')) {
    let start = 0;
    let used = 0;
    for (const { segment, index } of graphemes.segment(paragraph)) {
      if (used + em(segment) > width) {
        lines.push({ text: paragraph.slice(start, index), start: offset + start });
        start = index;
        used = 0;
      }
      used += em(segment);
    }
    lines.push({ text: paragraph.slice(start), start: offset + start });
    offset += paragraph.length + 1;
  }
  return lines;
}

export function cardFooter(text) {
  const width = 916 / 24;
  const rows = displayLines(text, width);
  if (rows.length <= 2) return { lines: rows.map((r) => r.text), visibleText: text };
  // Old or manually edited footers may already be longer than the two visible lines.
  const second = rows[1];
  let used = 0;
  let last = '';
  for (const { segment } of graphemes.segment(second.text)) {
    if (used + em(segment) + em('…') > width) break;
    last += segment;
    used += em(segment);
  }
  return { lines: [rows[0].text, last + '…'], visibleText: text.slice(0, second.start + last.length) };
}
export const sceneTextLines = (text) => displayLines(text, 17).map((r) => r.text);
export const fitsSceneText = (text) => text.length <= sceneTextLimit && sceneTextLines(text).length <= sceneLineLimit;

function addWhole(existing, rules, language, fits, before = false) {
  let added = '';
  for (const rule of rules) {
    if (contains(existing, rule) || contains(added, rule)) continue;
    const next = joinLines(added, phraseText(rule, language));
    if (fits(before ? joinLines(next, existing) : joinLines(existing, next))) added = next;
  }
  return before ? joinLines(added, existing) : joinLines(existing, added);
}

// Opening a new first/last page must preserve positions that were already satisfied.
// Compare the remaining rules in their configured order when only a subset fits.
function firstGain(rules, retained, inPlace, replacement) {
  if (!retained.every((p) => contains(replacement, p))) return;
  const difference = rules.find((p) => contains(inPlace, p) !== contains(replacement, p));
  if (difference && contains(replacement, difference)) return difference;
}

// Card news: cover is the first card, closing the last, every card is the footer line,
// and a phrase that is nowhere else goes on the last card.
export function placeInDeck(deck, phrases, language) {
  const slides = deck.slides.map((s) => ({ ...s }));
  let footer = deck.design.footer ?? '';
  const on = (i, p) => contains(slides[i].heading + '\n' + slides[i].body, p);
  const inFooter = (p) => contains(cardFooter(footer).visibleText, p);
  const toFooter = (p) => {
    if (inFooter(p)) return;
    const next = [footer, phraseText(p, language)].filter(Boolean).join(' · ');
    if (next.length <= footerLimit && cardFooter(next).visibleText === next) footer = next;
  };
  const fitsBody = (text) => text.length <= slideRoom;
  for (const p of phrases.filter((p) => p.at === 'every')) toFooter(p);
  for (const p of phrases.filter((p) => p.at === 'cover' && !inFooter(p))) {
    if (on(0, p)) continue;
    const body = joinLines(slides[0].body, phraseText(p, language));
    if (fitsBody(body)) slides[0].body = body;
    else toFooter(p);
  }

  const last = slides.length - 1;
  const ends = phrases.filter((p) =>
    !inFooter(p) && (p.at === 'closing' || (p.at === 'any' && !slides.some((_, i) => on(i, p)))),
  );
  const missing = ends.filter((p) => !on(last, p));
  if (missing.length) {
    const body = addWhole(slides[last].body, missing, language, fitsBody);
    const inPlace = joinLines(slides[last].heading, body);
    // A new last card must carry the old closing phrases and any every-card wording
    // already present on each card itself, even when that wording is too long for the footer.
    const onEveryCard = phrases.filter((p) => p.at === 'every' && !inFooter(p) && slides.every((_, i) => on(i, p)));
    const retained = [...onEveryCard, ...ends.filter((p) => on(last, p))];
    const newBody = addWhole('', [...retained, ...ends], language, fitsBody);
    if (slides.length < 20 && firstGain(ends, retained, inPlace, newBody)) {
      slides.push({ heading: '', body: newBody, image: '' });
      for (const p of ends.filter((p) => !contains(newBody, p))) toFooter(p);
    } else {
      slides[last].body = body;
      for (const p of missing.filter((p) => !contains(inPlace, p))) toFooter(p);
    }
  }
  return { ...deck, slides, design: { ...deck.design, ...(footer && { footer }) } };
}

const problem = (p, language, index) => ({
  at: p.at,
  text: phraseText(p, language),
  place: phrasePlaces[p.at],
  index,
  ...(p.source === 'plan' && { source: p.source }),
});

// A plan's exact wording and any workspace rules fetched during generation apply to the open
// draft. A brand rule may accept translations where the per-video wording must stay exact.
export function draftPhraseRules(brand, additions = []) {
  const rules = [...brand];
  for (const p of additions) {
    const known = rules.some((r) =>
      r.at === p.at && (p.source === 'plan' ? r.source === 'plan' && r.text === p.text : variants(r).includes(p.text)),
    );
    if (!known) rules.push(p);
  }
  return rules;
}

export function deckProblems(deck, phrases, language) {
  const footer = cardFooter(deck.design?.footer ?? '').visibleText,
    last = deck.slides.length - 1;
  const on = (i, p) => contains(deck.slides[i].heading + '\n' + deck.slides[i].body, p);
  return phrases.flatMap((p) => {
    if (p.at === 'caption' || contains(footer, p)) return [];
    const ok =
      p.at === 'cover'
        ? on(0, p)
        : p.at === 'closing'
          ? on(last, p)
          : p.at === 'any'
            ? deck.slides.some((_, i) => on(i, p))
            : deck.slides.every((_, i) => on(i, p));
    return ok
      ? []
      : [problem(p, language, p.at === 'cover' ? 0 : p.at === 'every' ? null : last)];
  });
}

// Scene videos: cover is the first scene, closing the last; "모든 장" (영상 내내) and captions
// are not drawn on video yet, so they are neither placed nor checked here.
export function sceneProblems(scenes, phrases, language) {
  const last = scenes.length - 1;
  const missing = phrases
    .filter((p) => ['cover', 'closing', 'any'].includes(p.at))
    .flatMap((p) => {
      const ok =
        p.at === 'cover'
          ? contains(scenes[0]?.text, p)
          : p.at === 'closing'
            ? contains(scenes[last]?.text, p)
            : scenes.some((s) => contains(s.text, p));
      return ok ? [] : [problem(p, language, p.at === 'cover' ? 0 : last)];
    });
  return missing.filter((p, i) => missing.findIndex((m) => m.at === p.at && m.text === p.text) === i);
}

export function placeInScenes(scenes, rules, language) {
  function boundary(first) {
    const target = first ? scenes[0] : scenes.at(-1);
    const required = rules.filter((p) =>
      p.at === (first ? 'cover' : 'closing') || (!first && p.at === 'any' && !scenes.some((s) => contains(s.text, p))),
    );
    const inPlace = addWhole(target.text, required, language, fitsSceneText, first);
    if (scenes.length < sceneLimit && required.some((p) => !contains(inPlace, p))) {
      const retained = required.filter((p) => contains(target.text, p));
      const text = addWhole('', [...retained, ...required], language, fitsSceneText);
      const gained = firstGain(required, retained, inPlace, text);
      if (gained) return { first, extra: { text, script: '' }, priority: rules.indexOf(gained) };
    }
    return { first, target, text: inPlace, priority: Infinity };
  }
  function apply(choice) {
    if (!choice.extra) choice.target.text = choice.text;
    else if (choice.first) scenes.unshift(choice.extra);
    else scenes.push(choice.extra);
  }
  const cover = boundary(true);
  // With one spare scene, compare both ends before spending it. Per-video requirements and
  // the explicit CTA precede brand defaults in rules, regardless of which end needs room.
  const closing = scenes.length === sceneLimit - 1 ? boundary(false) : null;
  const choice = closing && closing.priority < cover.priority ? closing : cover;
  apply(choice);
  apply(boundary(!choice.first));
}

// Text drafts: cover phrases go first and the rest at the end. A leading or trailing run of
// phrase paragraphs counts as the start or end, so running this again adds nothing.
export function placeInText(text, phrases, language) {
  const paragraphs = text
    .trim()
    .split(/\n\s*\n/u)
    .map((x) => x.trim())
    .filter(Boolean);
  const isPhrase = (para) => phrases.some((p) => variants(p).includes(para));
  let a = 0;
  while (a < paragraphs.length - 1 && isPhrase(paragraphs[a])) a++;
  let b = paragraphs.length;
  while (b > a + 1 && isPhrase(paragraphs[b - 1])) b--;
  const head = paragraphs.slice(0, a),
    body = paragraphs.slice(a, b),
    tail = paragraphs.slice(b),
    joined = body.join('\n\n');
  for (const p of phrases) {
    const all = [...head, ...body, ...tail].join('\n\n');
    const present =
      p.at === 'cover'
        ? variants(p).some((v) => head.includes(v) || joined.startsWith(v))
        : ['closing', 'caption'].includes(p.at)
          ? variants(p).some((v) => tail.includes(v) || joined.endsWith(v))
          : contains(all, p);
    if (!present) (p.at === 'cover' ? head : tail).push(phraseText(p, language));
  }
  return [...head, ...body, ...tail].join('\n\n');
}
