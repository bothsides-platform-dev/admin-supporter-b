import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Excel from 'exceljs';
import { initAnalytics, handleAnalytics, runAnalyticsQueue } from '../server/analytics.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE social_accounts(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,channel TEXT NOT NULL,external_id TEXT NOT NULL,name TEXT NOT NULL,credentials TEXT NOT NULL);
    CREATE TABLE posts(id TEXT PRIMARY KEY,workspace_id TEXT,title TEXT,text TEXT);
    CREATE TABLE deliveries(post_id TEXT,account_id TEXT,status TEXT,external_id TEXT,updated INTEGER);`);
  initAnalytics(db);
  t.after(() => db.close());
  let now = Date.parse('2026-11-24T08:00:00Z');
  const base = {
    db,
    workspaceId: 'w',
    env: {},
    now: () => now,
    accountToken: async () => 'fixture',
    request: async () => {
      throw Error('unexpected network call');
    },
  };
  const call = async (method, path = '', body = {}, opts = {}) => {
    const url = new URL('/api/analytics' + path, 'http://localhost');
    let result;
    await handleAnalytics({
      ...base,
      url,
      pathname: url.pathname,
      method,
      body,
      ...opts,
      send: (s, d) => {
        assert.equal(s, 200);
        result = d;
      },
    });
    return result;
  };
  function add(channel, ws = 'w', id = channel, external = 'source-' + id) {
    db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)').run(
      id,
      ws,
      channel,
      external,
      '이름',
      'secret-database-field',
    );
    return id;
  }
  return {
    base,
    db,
    call,
    add,
    advance: (ms) => {
      now += ms;
    },
  };
}
const days = 'from=2026-11-18&to=2026-11-24';
const reply = (data) => Response.json(data);
function xApi(url, opts) {
  assert.equal(url.hostname, 'api.x.com');
  assert.equal(opts.headers.Authorization, 'Bearer fixture');
  if (url.pathname.endsWith('/tweets')) {
    if (url.searchParams.has('pagination_token'))
      return reply({
        data: [
          {
            id: 'previous',
            text: '이전 글',
            created_at: '2026-11-13T02:00:00Z',
            public_metrics: { like_count: 3, reply_count: 1 },
          },
        ],
        meta: { result_count: 1 },
      });
    return reply({
      data: [
        {
          id: 'today',
          text: '신규 글',
          created_at: '2026-11-24T05:00:00Z',
          public_metrics: { like_count: 5, reply_count: 0 },
        },
        { id: 'hidden', text: '비공개 지표', created_at: '2026-11-21T03:00:00Z' },
      ],
      meta: { next_token: 'next', result_count: 2 },
    });
  }
  return reply({ data: { public_metrics: { followers_count: 50 } } });
}

test('reports have a real empty state and deny cross-workspace sync, reporting and history', async (t) => {
  const { add, call } = setup(t);
  add('x', 'private');
  assert.deepEqual((await call('GET')).accounts, []);
  await assert.rejects(
    () => call('POST', '/sync', { accountId: 'x' }),
    (e) => e.status === 404,
  );
  await assert.rejects(
    () => call('GET', '?account=x'),
    (e) => e.status === 404,
  );
  await assert.rejects(
    () => call('GET', '/history?account=x&post=private'),
    (e) => e.status === 404,
  );
  await assert.rejects(
    () => call('POST', '/report', {}),
    (e) => e.status === 422,
  );
  await assert.rejects(
    () => call('GET', '?from=2026-02-31&to=2026-05-29'),
    (e) => e.status === 400,
  );
});
test('X timeline pagination, daily snapshots and period summaries keep missing values distinct from zero', async (t) => {
  const { add, call, base, advance } = setup(t);
  add('x');
  base.request = xApi;
  assert.equal(await runAnalyticsQueue(base), true);
  assert.equal(await runAnalyticsQueue(base), false);
  const res = await call('POST', '/sync', { accountId: 'x', older: true });
  assert.equal(res.count, 1);
  let data = await call('GET', '?' + days);
  assert.equal(data.posts.length, 2);
  assert.equal(data.previousCount, 1);
  assert.deepEqual(data.summary.likes, { sum: 5, measured: 1 });
  assert.deepEqual(data.summary.comments, { sum: 0, measured: 1 });
  assert.equal(data.summary.views, undefined);
  assert.equal(data.previous.likes.sum, 3);
  assert.equal(data.groups.hour['14'].metrics.likes.sum, 5);
  assert.deepEqual(
    data.followers.map((p) => p.followers),
    [50],
  );
  assert.equal(data.accounts[0].hasOlder, 0);
  let seen;
  assert.equal(
    (
      await call(
        'POST',
        '/report?' + days,
        {},
        {
          generate: async (prompt) => {
            seen = prompt;
            return '성과 보고서';
          },
        },
      )
    ).report,
    '성과 보고서',
  );
  assert.match(seen, /신규 글/);
  assert.ok(!seen.includes('secret-database-field'));
  advance(86400000);
  base.request = async (url, options) => {
    const r = await xApi(url, options),
      d = await r.json();
    if (!url.pathname.endsWith('/tweets')) d.data.public_metrics.followers_count = 52;
    else d.data[0].public_metrics.like_count = 9;
    return reply(d);
  };
  assert.equal(await runAnalyticsQueue(base), true);
  const history = await call('GET', '/history?account=x&post=today&from=2026-11-24&to=2026-11-25');
  assert.deepEqual(
    history.map((p) => p.metrics.likes),
    [5, 9],
  );
  data = await call('GET', '?from=2026-11-24&to=2026-11-25');
  assert.deepEqual(
    data.followers.map((p) => p.followers),
    [50, 52],
  );
});
test('collecting one account holds a lease, and permission failures retain useful previous data', async (t) => {
  const { add, call, base } = setup(t);
  add('x');
  let resolve;
  const gate = new Promise((r) => (resolve = r));
  base.request = async (...args) => {
    await gate;
    return xApi(...args);
  };
  const first = call('POST', '/sync', { accountId: 'x' });
  await assert.rejects(
    () => call('POST', '/sync', { accountId: 'x' }),
    (e) => e.status === 409,
  );
  resolve();
  await first;
  base.request = async () => new Response('', { status: 403 });
  await assert.rejects(
    () => call('POST', '/sync', { accountId: 'x' }),
    (e) => e.status === 502 && /403/.test(e.message),
  );
  const data = await call('GET');
  assert.equal(data.summary.likes.sum, 5);
  assert.match(data.accounts[0].error, /403/);
});

test('YouTube uploads, Instagram media, Facebook posts, TikTok and Threads use channel fields', async (t) => {
  const { add, call, base } = setup(t);
  for (const channel of ['youtube', 'instagram', 'facebook', 'threads', 'tiktok']) add(channel);
  base.request = async (url, options) => {
    assert.equal(options.redirect, 'error');
    const path = url.pathname;
    if (path.endsWith('/channels'))
      return reply({
        items: [
          {
            statistics: { hiddenSubscriberCount: true, subscriberCount: '99' },
            contentDetails: { relatedPlaylists: { uploads: 'uploads' } },
          },
        ],
      });
    if (path.endsWith('/playlistItems'))
      return reply({ items: [{ contentDetails: { videoId: 'vid' } }] });
    if (path.endsWith('/videos'))
      return reply({
        items: [
          {
            id: 'vid',
            snippet: {
              title: '유튜브',
              channelId: 'source-youtube',
              publishedAt: '2026-11-24T05:00:00Z',
            },
            statistics: { viewCount: '50', likeCount: '0' },
          },
        ],
      });
    if (path.endsWith('source-instagram') || path.endsWith('source-facebook'))
      return reply({ id: 'source', followers_count: 115 });
    if (path.endsWith('/media'))
      return reply({
        data: [
          {
            id: 'ig',
            caption: '사진',
            timestamp: '2026-11-24T06:00:00Z',
            media_type: 'IMAGE',
            like_count: 35,
          },
        ],
      });
    if (path.endsWith('/published_posts'))
      return reply({
        data: [
          {
            id: 'fb',
            message: '소식',
            created_time: '2026-11-24T05:00:00Z',
            reactions: { summary: { total_count: 4 } },
          },
        ],
      });
    if (path.endsWith('/user/info/'))
      return reply({ data: { user: { follower_count: 22 } }, error: { code: 'ok' } });
    if (path.endsWith('/video/list/')) {
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).max_count, 20);
      return reply({
        data: {
          videos: [
            {
              id: 'video',
              title: '동영상',
              create_time: Date.parse('2026-11-24T03:00:00Z') / 1000,
              view_count: 12,
              like_count: 2,
              share_count: 0,
            },
          ],
        },
      });
    }
    if (path.endsWith('/threads_insights'))
      return reply({ data: [{ name: 'followers_count', total_value: { value: 89 } }] });
    if (path.endsWith('/threads'))
      return reply({
        data: [{ id: 'th', text: '스레드', timestamp: '2026-11-24T06:00:00Z', media_type: 'TEXT_POST' }],
      });
    if (path.endsWith('/insights'))
      return reply({
        data: [
          { name: 'likes', values: [{ value: 9 }] },
          { name: 'replies', values: [{ value: 4 }] },
        ],
      });
    throw Error('unexpected ' + path);
  };
  for (const accountId of ['youtube', 'instagram', 'facebook', 'threads', 'tiktok'])
    assert.equal((await call('POST', '/sync', { accountId })).count, 1);
  const data = await call('GET', '?' + days);
  assert.equal(data.posts.length, 5);
  assert.equal(data.followers.length, 4);
  assert.equal(data.summary.views.sum, 62);
  assert.equal(data.posts.find((p) => p.channel === 'youtube').metrics.comments, undefined);
  assert.equal(data.posts.find((p) => p.channel === 'threads').metrics.comments, 4);
  await assert.rejects(
    () => call('POST', '/report?account=facebook'),
    (e) => e.status === 422,
  );
});

test('LinkedIn requires explicit app permission and uses successful deliveries in its own workspace', async (t) => {
  const { add, call, base, db } = setup(t);
  add('linkedin');
  await assert.rejects(
    () => call('POST', '/sync', { accountId: 'linkedin' }),
    (e) => e.status === 422,
  );
  base.env.LINKEDIN_ANALYTICS = '1';
  db.prepare('INSERT INTO posts VALUES(?,?,?,?)').run('p', 'w', '링크드인 글', '');
  db.prepare('INSERT INTO deliveries VALUES(?,?,?,?,?)').run(
    'p',
    'linkedin',
    'sent',
    'urn:li:share:123',
    Date.parse('2026-11-24T06:00:00Z'),
  );
  base.request = async (url) => {
    if (url.pathname.endsWith('memberFollowersCount'))
      return reply({ elements: [{ memberFollowersCount: 100 }] });
    assert.equal(url.searchParams.get('entity'), '(share:urn:li:share:123)');
    return reply({ elements: [{ count: 4 }] });
  };
  assert.equal((await call('POST', '/sync', { accountId: 'linkedin' })).count, 1);
  assert.equal((await call('GET')).summary.impressions.sum, 4);
});
test('CSV, JSON and actual Excel exports contain only observed metrics', async (t) => {
  const { add, call, base } = setup(t);
  add('x');
  base.request = xApi;
  await call('POST', '/sync', { accountId: 'x' });
  const exportFile = (format) =>
    call('GET', '/export?format=' + format + '&' + days).then((f) => Buffer.from(f.base64, 'base64'));
  const csv = (await exportFile('csv')).toString();
  assert.match(csv, /신규 글/);
  const json = JSON.parse((await exportFile('json')).toString());
  assert.equal(json.summary.comments.sum, 0);
  assert.ok(!('views' in json.summary));
  assert.ok(!JSON.stringify(json).includes('secret-database-field'));
  const wb = new Excel.Workbook();
  await wb.xlsx.load(await exportFile('xlsx'));
  assert.deepEqual(
    wb.worksheets.map((s) => s.name),
    ['게시물', '팔로워 추이', '기간 비교'],
  );
  assert.equal(wb.worksheets[0].getCell('H2').value, 5);
});
