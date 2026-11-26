// Brand-level required phrases: where they go and whether they are still there.
// The same functions place phrases in new content and check edited content, so anything a
// placement produces passes its own check.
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

export const phraseText = (p, language) =>
  p.languages?.find((l) => sameName(l.language, language || ''))?.text || p.text;
const variants = (p) => [p.text, ...(p.languages ?? []).map((l) => l.text)].filter(Boolean);
const contains = (text, p) => variants(p).some((v) => (text ?? '').includes(v));

// Card news: cover is the first card, closing the last, every card is the footer line,
// and a phrase that is nowhere else goes on the last card.
export function placeInDeck(deck, phrases, language) {
  const slides = deck.slides.map((s) => ({ ...s }));
  const footer = deck.design.footer ? [deck.design.footer] : [];
  const on = (i, p) => contains(slides[i].heading + '\n' + slides[i].body, p);
  const covers = [],
    ends = [];
  for (const p of phrases) {
    if (footer.some((f) => contains(f, p))) continue;
    const text = phraseText(p, language);
    if (p.at === 'every') footer.push(text);
    else if (p.at === 'cover' && !on(0, p)) covers.push(text);
    else if (p.at === 'closing' && !on(slides.length - 1, p)) ends.push(text);
    else if (p.at === 'any' && !slides.some((_, i) => on(i, p))) ends.push(text);
  }
  const join = (body, lines) => [body, ...lines].filter(Boolean).join('\n');
  // A footer line is drawn on every card, so it also satisfies the cover and closing places.
  if (covers.length) {
    const body = join(slides[0].body, covers);
    if (body.length <= slideRoom) slides[0].body = body;
    else footer.push(...covers);
  }
  // End phrases stay together so each one remains on the last card.
  if (ends.length) {
    const last = slides.length - 1,
      body = join(slides[last].body, ends);
    if (body.length <= slideRoom) slides[last].body = body;
    else if (slides.length < 20 && join('', ends).length <= slideRoom)
      slides.push({ heading: '', body: join('', ends), image: '' });
    else footer.push(...ends);
  }
  return {
    ...deck,
    slides,
    design: { ...deck.design, ...(footer.length && { footer: footer.join(' · ').slice(0, 200) }) },
  };
}

export function deckProblems(deck, phrases) {
  const footer = deck.design?.footer ?? '',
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
      : [{ text: p.text, place: phrasePlaces[p.at], index: p.at === 'cover' ? 0 : p.at === 'every' ? null : last }];
  });
}

// Scene videos: cover is the first scene, closing the last; "모든 장" (영상 내내) and captions
// are not drawn on video yet, so they are neither placed nor checked here.
export const sceneLines = (phrases, language) =>
  phrases
    .filter((p) => ['cover', 'closing', 'any'].includes(p.at))
    .map((p) => ({ text: phraseText(p, language), at: { cover: 'first', closing: 'last', any: 'any' }[p.at], variants: variants(p) }));

export function sceneProblems(scenes, phrases) {
  const last = scenes.length - 1;
  return phrases
    .filter((p) => ['cover', 'closing', 'any'].includes(p.at))
    .flatMap((p) => {
      const ok =
        p.at === 'cover'
          ? contains(scenes[0]?.text, p)
          : p.at === 'closing'
            ? contains(scenes[last]?.text, p)
            : scenes.some((s) => contains(s.text, p));
      return ok ? [] : [{ text: p.text, place: phrasePlaces[p.at], index: p.at === 'cover' ? 0 : last }];
    });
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
