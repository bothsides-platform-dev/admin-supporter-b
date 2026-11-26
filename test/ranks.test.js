import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Excel from 'exceljs';
import { initRanks, handleRanks, runRankQueue } from '../server/ranks.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES('mine'),('theirs');",
  );
  initRanks(db);
  t.after(() => db.close());
  let now = Date.parse('2026-11-24T23:59:00Z');
  const base = {
    db,
    workspaceId: 'mine',
    env: { NAVER_CLIENT_ID: 'client-test', NAVER_CLIENT_SECRET: 'secret-test' },
    now: () => now,
    request: async () => {
      throw Error('Unexpected fetch');
    },
  };
  const call = async (method, suffix = '', body = {}, extra = {}) => {
    const url = new URL('/api/ranks' + suffix, 'http://localhost');
    let reply;
    await handleRanks({
      ...base,
      method,
      pathname: url.pathname,
      url,
      body,
      ...extra,
      send: (status, data) => {
        reply = { status, data };
      },
    });
    assert.ok(reply);
    return reply.data;
  };
  return {
    base,
    db,
    call,
    advance(ms) {
      now += ms;
    },
  };
}
const target = {
  keyword: '서울 산책',
  url: 'https://m.blog.naver.com/hello/1234',
  advertiser: '팀',
  memo: '비고',
  region: '서울',
  time: '09:00',
};
const response = (start, items, total) => Response.json({ start, items, total });
const csv = (text) => ({
  format: 'csv',
  text: '\uFEFF키워드,링크,유형,광고주,메모,지역,측정 시각\r\n' + text,
});
const notFound = (e) => e.status === 404;

test('rank target CRUD is scoped and protects stale updates, validating URLs and KST time', async (t) => {
  const { call } = setup(t);
  const row = await call('POST', '', target);
  assert.equal(row.nextAt, Date.parse('2026-11-25T00:00:00Z'));
  assert.equal(row.category, 'blog');
  assert.equal((await call('GET')).targets[0].id, row.id);
  await assert.rejects(() => call('GET', '/' + row.id, {}, { workspaceId: 'theirs' }), notFound);
  assert.equal((await call('GET', '', {}, { workspaceId: 'theirs' })).targets.length, 0);
  await assert.rejects(
    () => call('POST', '', { ...target, url: 'javascript:bad' }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    () => call('POST', '', { ...target, time: '24:05' }),
    (e) => e.status === 400,
  );
  const changed = await call('PUT', '/' + row.id, { ...row, keyword: '서울 날씨', time: '08:30' });
  assert.equal(changed.version, 2);
  assert.equal(changed.nextAt, Date.parse('2026-11-25T23:30:00Z'));
  await assert.rejects(
    () => call('DELETE', '/' + row.id, { version: 1 }),
    (e) => e.status === 409,
  );
  await call('DELETE', '/' + row.id, { version: 2 });
  assert.equal((await call('GET')).targets.length, 0);
});

test('a paged official blog search resolves mobile PostView variants and preserves the exact measured query', async (t) => {
  const { call, base } = setup(t);
  const row = await call('POST', '', target),
    starts = [];
  base.request = async (url, opts) => {
    assert.equal(url.origin, 'https://openapi.naver.com');
    assert.equal(url.pathname, '/v1/search/blog.json');
    assert.equal(url.searchParams.get('query'), '서울 산책');
    assert.equal(opts.headers['X-Naver-Client-Id'], 'client-test');
    assert.equal(opts.headers['X-Naver-Client-Secret'], 'secret-test');
    const start = Number(url.searchParams.get('start'));
    starts.push(start);
    return start === 1
      ? response(
          1,
          Array.from({ length: 100 }, (_, i) => ({ link: 'https://blog.naver.com/different/' + i })),
          139,
        )
      : response(101, [{ link: 'https://blog.naver.com/PostView.naver?blogId=hello&logNo=1234' }], 139);
  };
  const checked = await call('POST', '/' + row.id + '/check');
  assert.deepEqual(starts, [1, 101]);
  assert.equal(checked.position, 101);
  assert.equal(checked.scanned, 101);
  assert.equal((await call('GET', '/' + row.id + '/history')).records.length, 1);
  const edited = await call('PUT', '/' + row.id, { ...row, keyword: '새 키워드' });
  assert.equal(edited.latest, null);
  assert.equal((await call('GET', '/' + row.id + '/history')).records[0].keyword, '서울 산책');
  await assert.rejects(
    () => call('GET', '/' + row.id + '/history', {}, { workspaceId: 'theirs' }),
    notFound,
  );
});

test('missing, API errors, unsupported Place and unconfigured credentials remain distinguishable', async (t) => {
  const { call, base } = setup(t),
    row = await call('POST', '', target);
  base.request = async () => new Response('', { status: 429 });
  let result = await call('POST', '/' + row.id + '/check');
  assert.equal(result.status, 'error');
  assert.equal(result.position, null);
  assert.match(result.detail, /429/);
  base.request = async () => response(1, [], 0);
  result = await call('POST', '/' + row.id + '/check');
  assert.equal(result.status, 'missing');
  assert.equal(result.scanned, 0);
  await assert.rejects(
    () => call('POST', '/' + row.id + '/check', {}, { env: {} }),
    (e) => e.status === 503,
  );
  const place = await call('POST', '', {
    ...target,
    url: 'https://place.naver.com/restaurant/123',
    category: 'place',
  });
  assert.equal(place.nextAt, null);
  await assert.rejects(
    () => call('POST', '/' + place.id + '/check'),
    (e) => e.status === 422,
  );
  assert.equal((await call('GET', '/' + place.id + '/history')).records.length, 0);
});

test('daily schedule uses a single lease, retries transient errors, then advances to next KST day', async (t) => {
  const { call, base, advance } = setup(t),
    row = await call('POST', '', target);
  assert.equal(await runRankQueue(base), false);
  advance(60000);
  let release,
    inFlight = new Promise((resolve) => {
      release = resolve;
    });
  base.request = async () => {
    await inFlight;
    return new Response('', { status: 503 });
  };
  const first = runRankQueue(base);
  assert.equal(await runRankQueue(base), false);
  await assert.rejects(
    () => call('PUT', '/' + row.id, row),
    (e) => e.status === 409,
  );
  release();
  assert.equal(await first, true);
  assert.equal(await runRankQueue(base), false);
  advance(3600000);
  base.request = async () => response(1, [{ link: target.url }], 1);
  assert.equal(await runRankQueue(base), true);
  assert.equal(await runRankQueue(base), false);
  const after = await call('GET', '/' + row.id);
  assert.equal(after.nextAt, Date.parse('2026-11-26T00:00:00Z'));
  assert.equal(after.latest.position, 1);
  assert.deepEqual(
    (await call('GET', '/' + row.id + '/history')).records.map((r) => r.trigger),
    ['schedule', 'schedule'],
  );
});

test('shopping uses catalog product ID, cafe uses canonical article path, scan stops at 1,000', async (t) => {
  const { call, base } = setup(t);
  const shop = await call('POST', '', {
    ...target,
    url: 'https://search.shopping.naver.com/catalog/123',
  });
  base.request = async (url) => {
    assert.equal(url.pathname, '/v1/search/shop.json');
    return response(1, [{ link: 'https://store.example.com/item', productId: '123' }], 1);
  };
  assert.equal((await call('POST', '/' + shop.id + '/check')).position, 1);
  const cafe = await call('POST', '', {
    ...target,
    url: 'https://m.cafe.naver.com/ca-fe/web/cafes/42/articles/32',
  });
  base.request = async (url) => {
    assert.equal(url.pathname, '/v1/search/cafearticle.json');
    return response(1, [{ link: 'https://cafe.naver.com/ArticleRead.nhn?clubid=42&articleid=32' }], 1);
  };
  assert.equal((await call('POST', '/' + cafe.id + '/check')).position, 1);
  let calls = 0;
  base.request = async (url) => {
    calls++;
    return response(
      Number(url.searchParams.get('start')),
      Array(100).fill({ link: 'http://other.test/post' }),
      5000,
    );
  };
  const missing = await call('POST', '/' + cafe.id + '/check');
  assert.equal(missing.scanned, 1000);
  assert.equal(missing.status, 'missing');
  assert.equal(calls, 10);
});

test('CSV handles quotes, BOM and multiline cells, blocking partial imports and spreadsheet formulas on export', async (t) => {
  const { call } = setup(t),
    line = '"=서울,산책",https://blog.naver.com/me/2,블로그,팀,"줄1\n줄2 ""메모""",서울,8:30';
  assert.equal((await call('POST', '/import', csv(line))).count, 1);
  const [row] = (await call('GET')).targets;
  assert.equal(row.time, '08:30');
  assert.equal(row.memo, '줄1\n줄2 "메모"');
  const file = await call('GET', '/export?format=csv');
  assert.match(Buffer.from(file.base64, 'base64').toString(), /"'=서울,산책"/);
  await assert.rejects(
    () => call('POST', '/import', csv(line + '\r\n잘못된 행,bad,,,,,')),
    (e) => e.status === 400 && e.message.startsWith('3행'),
  );
  assert.equal((await call('GET')).targets.length, 1);
});

test('real Excel template, editable import and history export preserve actual worksheet contents', async (t) => {
  const { call, base } = setup(t);
  const file = await call('GET', '/export?kind=template&format=xlsx');
  const wb = new Excel.Workbook();
  await wb.xlsx.load(Buffer.from(file.base64, 'base64'));
  assert.deepEqual(
    wb.worksheets.map((s) => s.name),
    ['네이버 순위', '작성 방법'],
  );
  wb.worksheets[0].addRow(['서울 산책', target.url, '블로그', '팀', '메모', '서울', '09:00']);
  const body = { format: 'xlsx', base64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') };
  assert.equal((await call('POST', '/import', body)).count, 1);
  const [row] = (await call('GET')).targets;
  base.request = async () => response(1, [{ link: target.url }], 1);
  await call('POST', '/' + row.id + '/check');
  const history = await call('GET', '/export?kind=history&format=xlsx');
  const h = new Excel.Workbook();
  await h.xlsx.load(Buffer.from(history.base64, 'base64'));
  assert.equal(h.worksheets[0].getCell('G2').value, 1);
  assert.equal(h.worksheets[0].getCell('E2').value, '네이버 블로그 검색 API 정확도순');
});

test('the date table keeps the last valid search rank of each of six KST days for the current keyword', async (t) => {
  const { call, db } = setup(t),
    row = await call('POST', '', target);
  const add = (iso, status, position, keyword = row.keyword) =>
    db
      .prepare('INSERT INTO rank_checks VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), row.id, Date.parse(iso), keyword, row.url, row.category, status, position, 100, '', 'schedule');
  add('2026-11-19T14:59:00Z', 'found', 50); // 11-19 23:59 KST, before the table
  add('2026-11-19T15:00:00Z', 'found', 9); // 11-20 00:00 KST
  add('2026-11-23T14:00:00Z', 'missing', null);
  add('2026-11-24T01:00:00Z', 'found', 7);
  add('2026-11-24T05:00:00Z', 'found', 5); // later on the same KST day wins
  add('2026-11-24T15:30:00Z', 'found', 3); // 11-25 00:30 KST
  add('2026-11-24T16:00:00Z', 'error', null); // errors never hide the day's rank
  add('2026-11-24T17:00:00Z', 'found', 1, '이전 키워드');
  const { days } = await call('GET', '/' + row.id);
  assert.deepEqual(
    days.map((d) => [d.date, d.rankMeasured ? d.rank : '-', d.adMeasured]),
    [
      ['2026-11-20', 9, false],
      ['2026-11-21', '-', false],
      ['2026-11-22', '-', false],
      ['2026-11-23', null, false],
      ['2026-11-24', 5, false],
      ['2026-11-25', 3, false],
    ],
  );
});
