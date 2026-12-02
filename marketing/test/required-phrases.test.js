import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { cardFooter, deckProblems, placeInDeck, placeInText, sceneProblems } from '../public/required-phrases.js';
import { handleCarousels, initCarousels } from '../server/carousels.js';
import { initLibrary, generate, libraryRoute } from '../server/library.js';
import { initPersonas } from '../server/personas.js';

const phrases = [
  { text: '(주)온에어', at: 'cover', languages: [{ language: '영어', text: 'OnAir Inc.' }] },
  { text: '문의 1588-0000', at: 'closing', languages: [] },
  { text: '광고', at: 'every', languages: [] },
  { text: '공식 몰', at: 'any', languages: [] },
  { text: '#온에어', at: 'caption', languages: [] },
];
const deck = (slides) => ({ title: 't', design: { brand: '' }, slides });
const card = (heading, body = '') => ({ heading, body, image: '' });

test('every card placement passes the card check, including full cards and the card limit', () => {
  const cases = [
    deck([card('첫 장', '소개'), card('끝', '마무리')]),
    deck([card('한 장뿐')]),
    deck([card('가득', '가'.repeat(270)), card('끝', '나'.repeat(270))]),
    deck(Array.from({ length: 20 }, (_, i) => card(i + '장', '다'.repeat(270)))),
    deck([card('이미 있음', '(주)온에어'), card('끝', '공식 몰\n문의 1588-0000')]),
  ];
  for (const input of cases) {
    const placed = placeInDeck(input, phrases, '한국어');
    assert.deepEqual(deckProblems(placed, phrases), [], JSON.stringify(placed));
    assert.ok(placed.slides.length <= 20 && placed.slides.every((s) => s.body.length <= 640));
  }
  const small = placeInDeck(cases[0], phrases, '한국어');
  assert.deepEqual(small.slides.map((s) => s.body), ['소개\n(주)온에어', '마무리\n문의 1588-0000\n공식 몰']);
  assert.equal(small.design.footer, '광고');
  // A full last card gets a new card holding all end phrases; a full cover falls back to the footer.
  const full = placeInDeck(cases[2], phrases, '한국어');
  assert.equal(full.slides.length, 3);
  assert.equal(full.slides[2].body, '문의 1588-0000\n공식 몰');
  assert.equal(full.design.footer, '광고 · (주)온에어');
  // Twenty full cards put everything in the footer.
  assert.equal(placeInDeck(cases[3], phrases, '한국어').design.footer, '광고 · (주)온에어 · 문의 1588-0000 · 공식 몰');
  // Language text is used, and any language's text counts as present.
  const english = placeInDeck(cases[0], phrases, 'English');
  assert.match(english.slides[0].body, /\(주\)온에어/);
  assert.match(placeInDeck(cases[0], phrases, '영어').slides[0].body, /OnAir Inc\./);
  // Editing a phrase away is reported on its card; captions are not card text.
  const edited = { ...small, slides: [card('첫 장', '소개'), small.slides[1]] };
  assert.deepEqual(deckProblems(edited, phrases), [{ at: 'cover', text: '(주)온에어', place: '표지', index: 0 }]);
});

test('footer placement keeps the original footer and skips whole phrases beyond its two rendered lines', () => {
  const input = deck([card('표지', '원문'), card('마지막', '원문 끝')]);
  input.design.footer = '작성자 표시';
  const tooLong = ['가', '나', '다'].map((c) => c.repeat(80));
  const rules = [
    { at: 'every', text: tooLong[0] },
    { at: 'every', text: tooLong[1] },
    { at: 'every', text: '기본 표기', languages: [{ language: '한국어', text: tooLong[2] }] },
    { at: 'every', text: '광고' },
  ];
  const placed = placeInDeck(input, rules, '한국어');
  assert.equal(placed.design.footer, '작성자 표시 · 광고');
  assert.deepEqual(placed.slides, input.slides);
  assert.deepEqual(cardFooter(placed.design.footer).lines, ['작성자 표시 · 광고']);
  assert.deepEqual(deckProblems(placed, rules, '한국어').map((p) => p.text), tooLong);
  assert.deepEqual(placeInDeck(placed, rules, '한국어'), placed);

  const legacy = { ...input, design: { footer: '원'.repeat(72) + '늘 보이는 안내' } };
  const rule = { at: 'every', text: '늘 보이는 안내' };
  assert.equal(cardFooter(legacy.design.footer).lines.length, 2);
  assert.ok(cardFooter(legacy.design.footer).lines[1].endsWith('…'));
  assert.deepEqual(deckProblems(legacy, [rule]).map((p) => p.text), [rule.text]);
  assert.equal(placeInDeck(legacy, [rule]).design.footer, legacy.design.footer);
  for (const slide of legacy.slides) slide.body += '\n' + rule.text;
  assert.deepEqual(deckProblems(legacy, [rule]), []);
});

test('replacing a full closing card keeps the closing phrases already present and all source cards', () => {
  const earlier = '이용 조건';
  const input = deck([card('표지'), card(earlier, '가'.repeat(270))]);
  const rules = [earlier, '문의 신청'].map((text) => ({ at: 'closing', text }));
  const placed = placeInDeck(input, rules);
  assert.deepEqual(placed.slides.slice(0, 2), input.slides);
  assert.equal(placed.slides.at(-1).body, '이용 조건\n문의 신청');
  assert.deepEqual(deckProblems(placed, rules), []);

  const every = { at: 'every', text: '나'.repeat(80) };
  const onAllCards = deck([card('첫 장', every.text), card(earlier, every.text.padEnd(270, '가'))]);
  const extended = placeInDeck(onAllCards, [...rules, every]);
  assert.equal(extended.slides.length, 3);
  assert.deepEqual(extended.slides.slice(0, 2), onAllCards.slides);
  assert.ok(extended.slides[2].body.includes(every.text));
  assert.deepEqual(deckProblems(extended, [...rules, every]), []);
});

test('text drafts put cover phrases first and the rest at the end once', () => {
  const out = placeInText('  본문입니다.  ', phrases, '영어');
  assert.equal(out, 'OnAir Inc.\n\n본문입니다.\n\n문의 1588-0000\n\n광고\n\n공식 몰\n\n#온에어');
  assert.equal(placeInText(out, phrases, '영어'), out);
  assert.equal(placeInText('공식 몰 소식', [phrases[3]]), '공식 몰 소식');
  // Empty text gets only the phrases, and two cover phrases keep their order on every run.
  assert.equal(placeInText('', [phrases[4]]), '#온에어');
  assert.equal(placeInText('', [phrases[0], phrases[1]]), '(주)온에어\n\n문의 1588-0000');
  const covers = [phrases[0], { text: '공지', at: 'cover', languages: [] }];
  const twice = placeInText('본문', covers);
  assert.equal(twice, '(주)온에어\n\n공지\n\n본문');
  assert.equal(placeInText(twice, covers), twice);
  assert.deepEqual(sceneProblems([{ text: '(주)온에어\n소개' }, { text: '문의 1588-0000 공식 몰' }], phrases), []);
});

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('alpha');");
  initCarousels(db);
  initLibrary(db);
  initPersonas(db);
  db.prepare("INSERT INTO voice_settings VALUES('alpha','[]',?,1,?)").run(
    JSON.stringify(['광고']),
    JSON.stringify({ phrases }),
  );
  t.after(() => db.close());
  return db;
}

test('generated card news gets brand phrases and keeps its footer after saving', async (t) => {
  const db = setup(t);
  const call = async (method, suffix, body) => {
    let response;
    await handleCarousels({
      db,
      method,
      workspaceId: 'alpha',
      pathname: '/api/carousels' + suffix,
      body,
      send: (status, data) => (response = { status, data }),
    });
    return response;
  };
  const draft = (await call('POST', '/generate', { mode: 'text', source: '첫 장\n소개\n\n끝 장\n마무리' })).data;
  assert.deepEqual(deckProblems(draft, phrases), []);
  assert.equal(draft.design.footer, '광고');
  const saved = await call('POST', '', draft);
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  assert.equal((await call('GET', '/' + saved.data.id)).data.design.footer, '광고');
  assert.equal((await call('POST', '', { ...draft, design: { ...draft.design, footer: '가'.repeat(201) } })).status, 400);

  db.prepare("INSERT INTO brands(workspace_id,language) VALUES('alpha','영어')").run();
  const localized = (await call('POST', '/generate', { mode: 'text', source: '첫 장\n소개' })).data;
  assert.equal(localized.unplacedPhrases, undefined);
  assert.match(localized.slides[0].body, /OnAir Inc\./);
  localized.slides[0].body = '';
  assert.equal(deckProblems(localized, phrases, localized.phraseLanguage)[0].text, 'OnAir Inc.');

  const overflow = ['가', '나', '다'].map((c) => ({ at: 'every', text: c.repeat(80) }));
  db.prepare('UPDATE voice_settings SET rules=?').run(JSON.stringify({ phrases: overflow }));
  const { status, data } = await call('POST', '/generate', { mode: 'text', source: '첫 장\n소개' });
  assert.equal(status, 200);
  assert.equal(data.slides[0].body, '소개');
  assert.equal(data.design.footer, '');
  assert.deepEqual(data.unplacedPhrases, overflow.map((p) => ({ ...p, place: '모든 장', index: null })));
  assert.equal((await call('POST', '', data)).status, 201);
});

test('AI-planned card news gets the same placement as text mode', async (t) => {
  const db = setup(t);
  let response;
  await handleCarousels({
    db,
    method: 'POST',
    workspaceId: 'alpha',
    pathname: '/api/carousels/generate',
    body: { mode: 'ai', source: '소재' },
    generate: async () =>
      JSON.stringify({ title: '기획', slides: [{ heading: '표지', body: '소개' }, { heading: '끝', body: '정리' }] }),
    send: (status, data) => (response = { status, data }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.deepEqual(
    response.data.slides.map((s) => s.body),
    ['소개\n(주)온에어', '정리\n문의 1588-0000\n공식 몰'],
  );
  assert.deepEqual(deckProblems(response.data, phrases), []);
});

test('AI drafts end with brand phrases and are checked for banned words after insertion', async (t) => {
  const db = setup(t);
  let reply;
  const ctx = {
    db,
    workspaceId: 'alpha',
    env: { AI_API_KEY: 'fixture', AI_MODEL: 'writer' },
    method: 'POST',
    pathname: '/api/write',
    body: { action: 'draft', source: '소재', language: '한국어' },
    request: async () => Response.json({ choices: [{ message: { content: '새 소식입니다.' } }] }),
    send: (status, data) => (reply = { status, data }),
  };
  ctx.generate = (prompt, rules) => generate(ctx, prompt, rules);
  await libraryRoute(ctx);
  assert.equal(reply.status, 200);
  assert.equal(reply.data.content, '(주)온에어\n\n새 소식입니다.\n\n문의 1588-0000\n\n광고\n\n공식 몰\n\n#온에어');
  // The banned term comes from the inserted "every" phrase, so the warning covers the final text.
  assert.equal(reply.data.total, 1);
  ctx.body = { action: 'proofread', source: '소재', language: '한국어' };
  await libraryRoute(ctx);
  assert.equal(reply.data.content, '새 소식입니다.');
});
