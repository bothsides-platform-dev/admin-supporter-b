import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initPersonas, handlePersonas, checkExpressions } from '../server/personas.js';
import { initLibrary, generate, libraryRoute } from '../server/library.js';

const voice = {
  name: '편집자',
  voice: '차분하게',
  hook: '질문',
  structure: '관찰 뒤 예시',
  cta: '답을 묻기',
};
function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE workspaces(id TEXT PRIMARY KEY);INSERT INTO workspaces VALUES('one'),('two');
    CREATE TABLE social_accounts(id TEXT PRIMARY KEY,workspace_id TEXT,name TEXT,channel TEXT);
    INSERT INTO social_accounts VALUES('a','one','첫 계정','x'),('b','one','둘째 계정','threads'),('c','two','타인','instagram'),('d','one','페이지','facebook');
    CREATE TABLE analytics_posts(account_id TEXT,external_id TEXT,title TEXT,metrics TEXT,published INTEGER);`);
  initLibrary(db);
  initPersonas(db);
  t.after(() => db.close());
  const base = {
    db,
    workspaceId: 'one',
    env: { AI_API_KEY: 'fixture', AI_MODEL: 'test-model' },
    generate: async () => JSON.stringify(voice),
  };
  const call = async (method, path = '', body = {}, opts = {}) => {
    const url = new URL('/api/personas' + path, 'http://localhost');
    let result;
    await handlePersonas({
      ...base,
      method,
      url,
      pathname: url.pathname,
      body,
      ...opts,
      send: (s, d) => {
        assert.ok(s >= 200 && s < 300);
        result = d;
      },
    });
    return result;
  };
  const put = (id, content, metrics, account = 'a', ts = 5) =>
    db
      .prepare('INSERT INTO analytics_posts VALUES(?,?,?,?,?)')
      .run(account, id, content, JSON.stringify(metrics), ts);
  return { base, db, call, put };
}
test('accounts and unconnected brand documents each have two independent persona slots', async (t) => {
  const { call } = setup(t);
  const first = await call('POST', '', { ...voice, accountId: 'a' });
  assert.equal(first.slot, 1);
  assert.equal((await call('POST', '', { ...voice, accountId: 'a' })).slot, 2);
  await assert.rejects(
    () => call('POST', '', { ...voice, accountId: 'a' }),
    (e) => e.status === 409,
  );
  assert.equal((await call('POST', '', voice)).slot, 1);
  assert.equal((await call('POST', '', { ...voice, accountId: 'b' })).slot, 1);
  await assert.rejects(
    () => call('POST', '', { ...voice, accountId: 'c' }),
    (e) => e.status === 404,
  );
  await assert.rejects(
    () => call('GET', '/' + first.id, {}, { workspaceId: 'two' }),
    (e) => e.status === 404,
  );
  const edited = await call('PUT', '/' + first.id, { ...first, voice: '명료하게' });
  await assert.rejects(
    () => call('PUT', '/' + first.id, first),
    (e) => e.status === 409,
  );
  await call('DELETE', '/' + first.id, { version: edited.version });
  assert.equal((await call('POST', '', { ...voice, accountId: 'a' })).slot, 1);
});
test('brand source or synced own posts generate an editable analysis without saving or leaking other posts', async (t) => {
  const { call, put } = setup(t);
  put('1', '우리의 사례', {});
  put('1', '다른 고객사 문구', {}, 'c');
  let prompt = '';
  const ai = {
    generate: async (p) => {
      prompt = p;
      return JSON.stringify(voice);
    },
  };
  const analyzed = await call('POST', '/analyze', { accountId: 'a', sourceType: 'posts' }, ai);
  assert.equal(analyzed.sampleCount, 1);
  assert.equal(analyzed.structure, voice.structure);
  assert.ok(prompt.includes('우리의 사례'));
  assert.ok(!prompt.includes('다른 고객사 문구'));
  const brand = await call(
    'POST',
    '/analyze',
    { sourceType: 'brand', source: '캠페인 설명', language: 'English' },
    ai,
  );
  assert.equal(brand.accountId, null);
  assert.match(prompt, /캠페인 설명/);
  assert.equal((await call('GET')).personas.length, 0);
  await assert.rejects(
    () => call('POST', '/analyze', { accountId: 'b', sourceType: 'posts' }),
    (e) => e.status === 422,
  );
  await assert.rejects(
    () =>
      call(
        'POST',
        '/analyze',
        { sourceType: 'brand', source: '우리' },
        { generate: async () => '{bad' },
      ),
    (e) => e.status === 502,
  );
});
test('literal forbidden expressions retain UTF-16 selection positions, line numbers and overlapping terms', async (t) => {
  const { call } = setup(t);
  await call('PUT', '/settings', { version: 0, terms: ['1위', '업계 1위', '.*'], locales: [] });
  const text = '안녕하세요\n🍊 업계 1위. 1위! .*';
  const r = await call('POST', '/check', {
    sections: [
      { label: '표지', text },
      { label: '마지막 장', text: '1위' },
    ],
  });
  assert.equal(r.total, 5);
  assert.deepEqual(
    r.matches.map((x) => x.line),
    [2, 2, 2, 2, 1],
  );
  for (const m of r.matches.slice(0, 4)) assert.equal(text.slice(m.start, m.end), m.term);
  assert.equal(r.matches.at(-1).label, '마지막 장');
  const large = checkExpressions(['a'], [{ text: 'a'.repeat(800) }]);
  assert.equal(large.total, 800);
  assert.equal(large.matches.length, 500);
  assert.equal((await call('POST', '/check', { text: '1위' }, { workspaceId: 'two' })).total, 0);
  await assert.rejects(
    () => call('PUT', '/settings', { version: 0, terms: [], locales: [] }),
    (e) => e.status === 409,
  );
});
test('banned expressions ignore case and term spacing, but not addresses, email, accounts or hashtags', () => {
  const text = 'FREE 배송! 업계1위 업계  1위\nhttps://shop.test/free @free_shop #업계1위 help@free.test free';
  const r = checkExpressions(['free', '업계 1위'], [{ label: '원고', text }]);
  assert.deepEqual(
    r.matches.map((m) => [m.term, m.text, m.line]),
    [
      ['free', 'FREE', 1],
      ['업계 1위', '업계1위', 1],
      ['업계 1위', '업계  1위', 1],
      ['free', 'free', 2],
    ],
  );
  assert.equal(r.total, 4);
  for (const m of r.matches) assert.equal(text.slice(m.start, m.end), m.text);
  // A term without spaces does not match words that only touch across a space.
  assert.equal(checkExpressions(['사기'], [{ text: '공짜 사 기회' }]).total, 0);
});
test('writer sends selected voice and target-language instructions to the configured provider and flags output terms', async (t) => {
  const { call, base } = setup(t);
  const p = await call('POST', '', voice);
  await call('PUT', '/settings', {
    version: 0,
    locales: [
      { language: 'English', voice: 'Use we', cta: 'Join us.' },
      { language: '일본어', voice: 'です', cta: '' },
    ],
    terms: ['1위'],
  });
  let outbound, reply;
  const ctx = {
    ...base,
    method: 'POST',
    pathname: '/api/write',
    body: { personaId: p.id, action: 'draft', source: '소재', language: 'english', channel: 'Threads' },
    request: async (_url, opts) => {
      outbound = JSON.parse(opts.body);
      return Response.json({ choices: [{ message: { content: '업계 1위' } }] });
    },
    send: (status, data) => {
      assert.equal(status, 200);
      reply = data;
    },
  };
  ctx.generate = (prompt, rules) => generate(ctx, prompt, rules);
  await libraryRoute(ctx);
  assert.equal(outbound.model, 'test-model');
  assert.match(outbound.messages[0].content, /Use we/);
  assert.match(outbound.messages[0].content, /차분하게/);
  assert.ok(!outbound.messages[0].content.includes('です'));
  assert.equal(reply.total, 1);
  assert.equal(reply.content.slice(reply.matches[0].start, reply.matches[0].end), '1위');
  ctx.workspaceId = 'two';
  await assert.rejects(
    () => libraryRoute(ctx),
    (e) => e.status === 404,
  );
});
test('remix ranks only eligible workspace posts, keeps a missing rate distinct from zero and limits distinct sources to five', async (t) => {
  const { call, put } = setup(t);
  put('p', '상위 글', { likes: 8, views: 20, comments: 2 });
  put('q', '뒤의 글', { likes: 0, views: 10 });
  put('r', '측정값 없음', {});
  put('outside', '타인 비공개', { likes: 1000 }, 'c');
  put('fb', '페이스북', { likes: 500 }, 'd');
  const sorted = await call('GET', '/best?sort=engagement');
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['p', 'q', 'r'],
  );
  assert.deepEqual(
    sorted.map((p) => p.engagement),
    [50, 0, null],
  );
  const picks = sorted.slice(0, 2).map((p) => ({ accountId: p.accountId, id: p.id }));
  let prompt;
  const r = await call(
    'POST',
    '/remix',
    { posts: picks, topic: '가을', language: '한국어' },
    {
      generate: async (p) => {
        prompt = p;
        return '합친 원고';
      },
    },
  );
  assert.equal(r.content, '합친 원고');
  assert.match(prompt, /상위 글/);
  assert.match(prompt, /가을/);
  assert.ok(!prompt.includes('타인 비공개'));
  await assert.rejects(
    () => call('POST', '/remix', { posts: Array(6).fill(picks[0]) }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    () => call('POST', '/remix', { posts: [picks[0], picks[0]] }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    () => call('POST', '/remix', { posts: [{ accountId: 'c', id: 'outside' }] }),
    (e) => e.status === 404,
  );
});
test('banned expression checks stay fast on long unbroken, tag-heavy or many-line text', () => {
  for (const text of ['a'.repeat(100000), '#a x '.repeat(20000), 'x\n'.repeat(50000)]) {
    const started = performance.now();
    checkExpressions(['x'], [{ text }]);
    assert.ok(performance.now() - started < 1000, 'check took too long for ' + text.slice(0, 6));
  }
});
const rules = {
  nouns: [
    {
      official: '포스테디',
      wrong: ['포스티디', 'Posteddy'],
      note: '회사명',
      languages: [{ language: 'English', official: 'Posteady' }],
    },
    { official: 'Studio Pro', wrong: ['Studio'], note: '', languages: [] },
  ],
  confusables: [{ names: [{ name: '김민수', note: '대표' }, { name: '김민서', note: '디자이너' }] }],
  company: { homepage: 'https://posteady.test', intro: '소셜 예약 도구' },
};
test('brand rules are validated, kept when omitted and kept apart from banned terms', async (t) => {
  const { call } = setup(t);
  const saved = await call('PUT', '/settings', { version: 0, locales: [], terms: ['최저가'], ...rules });
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.nouns[0].wrong, ['포스티디', 'Posteddy']);
  // Saving only the terms keeps the other rules.
  const terms = await call('PUT', '/settings', { version: 1, locales: [], terms: [] });
  assert.deepEqual(terms.nouns, saved.nouns);
  assert.deepEqual(terms.company, rules.company);
  const rejected = async (body, pattern) =>
    assert.rejects(
      () => call('PUT', '/settings', { version: 2, locales: [], terms: [], ...body }),
      (e) => e.status === 400 && pattern.test(e.message),
    );
  await rejected({ nouns: [{ official: 'A', wrong: ['A'] }] }, /정식 표기를 틀리기 쉬운 표기로/);
  await rejected({ nouns: [{ official: 'A', wrong: ['B'] }, { official: 'C', wrong: ['B'] }] }, /두 번/);
  await rejected(
    { nouns: [{ official: '김민수', wrong: ['김민서'] }], confusables: rules.confusables },
    /헷갈리기 쉬운 이름에 적은 이름/,
  );
  await rejected({ confusables: [{ names: [{ name: '하나' }] }] }, /두 개 이상/);
  await rejected({ company: { homepage: 'javascript:alert(1)', intro: '' } }, /http/);
  assert.equal((await call('GET')).settings.version, 2);
});

test('AI results use official spellings and the prompt carries names and company facts', async (t) => {
  const { call, base } = setup(t);
  await call('PUT', '/settings', { version: 0, locales: [], terms: [], ...rules });
  let outbound, content;
  const ctx = {
    ...base,
    body: {},
    request: async (_url, opts) => {
      outbound = JSON.parse(opts.body);
      return Response.json({ choices: [{ message: { content } }] });
    },
  };
  // Matching is exact: an unlisted case such as POSTEDDY stays as written.
  content = '포스티디와 Posteddy, POSTEDDY, Studio Pro와 Studio를 소개합니다. 김민서 디자이너';
  assert.equal(
    await generate(ctx, '소개'),
    '포스테디와 포스테디, POSTEDDY, Studio Pro와 Studio Pro를 소개합니다. 김민서 디자이너',
  );
  const system = outbound.messages[0].content;
  assert.match(system, /"official":"포스테디"/);
  assert.match(system, /never substitute one name for another/);
  assert.match(system, /소셜 예약 도구/);
  assert.match(system, /never invent achievements or figures/);
  // JSON keys stay intact; only string values change, and the language spelling is used.
  ctx.body = { language: 'english' };
  content = '```json\n{"Studio":"포스테디 by Posteddy","list":["포스티디"]}\n```';
  assert.deepEqual(JSON.parse(await generate(ctx, '소개')), {
    Studio: 'Posteady by Posteady',
    list: ['Posteady'],
  });
  assert.match(outbound.messages[0].content, /"official":"Posteady"/);
});

test('name corrections leave links, email addresses, accounts and hashtags as written', async () => {
  const { nameFixes, correctText } = await import('../public/brand-rules.js');
  const rule = nameFixes([{ official: 'Posteady', wrong: ['Posteddy', 'posteady'], languages: [] }]);
  assert.equal(
    correctText('https://posteady.com/Posteddy-guide help@posteady.com @posteady #posteady posteady Posteddy', rule),
    'https://posteady.com/Posteddy-guide help@posteady.com @posteady #posteady Posteady Posteady',
  );
  // An official spelling that contains a wrong spelling is left intact.
  const longer = nameFixes([{ official: 'Studio Pro', wrong: ['Studio'], languages: [] }]);
  assert.equal(correctText('Studio Pro, Studio', longer), 'Studio Pro, Studio Pro');
});
test('a remix gets the brand required phrases', async (t) => {
  const { call, put } = setup(t);
  await call('PUT', '/settings', {
    version: 0,
    locales: [],
    terms: [],
    phrases: [
      { text: '(주)온에어', at: 'cover', languages: [] },
      { text: '#온에어', at: 'caption', languages: [] },
    ],
  });
  put('p', '상위 글', { likes: 8 });
  const r = await call(
    'POST',
    '/remix',
    { posts: [{ accountId: 'a', id: 'p' }], language: '한국어' },
    { generate: async () => '합친 원고' },
  );
  assert.equal(r.content, '(주)온에어\n\n합친 원고\n\n#온에어');
});
