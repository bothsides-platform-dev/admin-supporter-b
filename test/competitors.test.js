import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { initCompetitors, handleCompetitors, runCompetitorQueue } from '../server/competitors.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('w'),('x');
    CREATE TABLE social_accounts(id TEXT PRIMARY KEY,workspace_id TEXT,channel TEXT,external_id TEXT,name TEXT);INSERT INTO social_accounts VALUES('ig','w','instagram','business1','우리 계정'),('th','w','threads','thread1','우리 Threads'),('other','x','instagram','business2','다른 계정');`);
  initCompetitors(db);
  let now = Date.parse('2026-01-18T21:00:00+09:00'),
    followers = 300,
    allow = true,
    gated = null;
  const calls = [];
  const ctx = {
    db,
    workspaceId: 'w',
    env: { COMPETITOR_THREADS: '1', COMPETITOR_INSTAGRAM: '1' },
    now: () => now,
    accountToken: async (a) => 'token-' + a.id,
    request: async (url, opts) => {
      calls.push({ url, opts });
      if (gated) await gated;
      if (!allow) return new Response('denied', { status: 403 });
      if (url.hostname === 'graph.threads.com') {
        const username = url.searchParams.get('username');
        if (url.pathname.endsWith('profile_lookup'))
          return Response.json({
            username,
            name: 'Threads Brand',
            follower_count: followers,
            reposts_count: 7,
            likes_count: 80,
            views_count: 210,
          });
        return Response.json({
          data: [
            {
              id: 'tp',
              username,
              media_type: 'TEXT_POST',
              text: '좋은 글',
              timestamp: '2026-01-18T06:00:00Z',
              permalink: 'https://www.threads.com/@brand/post/test',
            },
          ],
        });
      }
      assert.equal(url.hostname, 'graph.facebook.com');
      const username = url.searchParams.get('fields').match(/username\(([^)]+)\)/)[1];
      return Response.json({
        business_discovery: {
          id: 'brand-ig',
          username,
          name: '참고 계정',
          biography: '소개',
          followers_count: followers,
          media_count: 22,
          media: {
            data: [
              {
                id: 'a',
                caption: '=4+5',
                timestamp: '2026-01-18T07:00:00Z',
                media_type: 'IMAGE',
                comments_count: 0,
                permalink: 'https://www.instagram.com/p/aa/',
              },
              {
                id: 'b',
                caption: '짧은 영상',
                timestamp: '2026-01-18T06:00:00Z',
                media_type: 'VIDEO',
                view_count: 49,
                like_count: 11,
                permalink: 'https://www.instagram.com/p/bb/',
              },
            ],
          },
        },
      });
    },
  };
  async function call(method, path, body = {}, extra = {}) {
    const url = new URL('/api/competitors' + path, 'http://localhost');
    let response;
    await handleCompetitors({
      ...ctx,
      ...extra,
      method,
      pathname: url.pathname,
      url,
      body,
      send(status, data) {
        response = { status, data };
      },
    });
    return response?.data;
  }
  async function add(channel = 'instagram', other = {}) {
    const preview = await call('POST', '/lookup', {
      sourceId: channel === 'threads' ? 'th' : 'ig',
      channel,
      username: '@Brand',
    });
    return call('POST', '', { token: preview.token, ...other });
  }
  t.after(() => db.close());
  return {
    ctx,
    call,
    add,
    calls,
    setTime: (v) => (now = Date.parse(v)),
    setFollowers: (v) => (followers = v),
    deny: () => (allow = false),
    gate: (p) => (gated = p),
  };
}
test('lookup, previews, connected accounts and workspace tags are scoped, and retrying registration is safe', async (t) => {
  const s = setup(t),
    initial = await s.call('GET', '');
  assert.deepEqual(initial.rows, []);
  assert.deepEqual(initial.posts, []);
  await assert.rejects(
    s.call('POST', '/lookup', { channel: 'instagram', sourceId: 'other', username: 'brand' }),
    { status: 404 },
  );
  await assert.rejects(
    s.call('POST', '/lookup', { channel: 'tiktok', sourceId: 'ig', username: 'brand' }),
    { status: 400 },
  );
  await assert.rejects(
    s.call('POST', '/lookup', { channel: 'threads', sourceId: 'th', username: 'brand' }, { env: {} }),
    { status: 503 },
  );
  assert.equal(s.calls.length, 0);
  const preview = await s.call('POST', '/lookup', {
    sourceId: 'ig',
    channel: 'instagram',
    username: '@Brand',
  });
  assert.match(s.calls[0].url.searchParams.get('fields'), /business_discovery\.username\(brand\)/);
  assert.equal(s.calls[0].opts.headers.Authorization, 'Bearer token-ig');
  const tag = await s.call('POST', '/tags', { name: '참고', color: '#123456' });
  const body = { token: preview.token, scopeId: 'ig', tags: [tag.id] };
  await assert.rejects(s.call('POST', '', body, { workspaceId: 'x' }), { status: 404 });
  const saved = await s.call('POST', '', body);
  assert.equal((await s.call('POST', '', body)).id, saved.id);
  await assert.rejects(s.add('instagram', { scopeId: 'ig' }), { status: 409 });
  assert.equal((await s.call('GET', '?scope=th')).rows.length, 0);
  assert.equal((await s.call('GET', '?tag=' + tag.id)).rows[0].id, saved.id);
  await assert.rejects(s.call('PATCH', '/' + saved.id, { tags: Array(4).fill(tag.id) }), {
    status: 400,
  });
  assert.deepEqual((await s.call('GET', '', {}, { workspaceId: 'x' })).rows, []);
  await assert.rejects(s.call('POST', '/' + saved.id + '/sync', {}, { workspaceId: 'x' }), {
    status: 404,
  });
  await s.call('DELETE', '/tags/' + tag.id);
  assert.deepEqual((await s.call('GET', '')).rows[0].tags, []);
  await s.call('DELETE', '/' + saved.id);
  assert.equal(s.ctx.db.prepare('SELECT COUNT(*) n FROM competitor_samples').get().n, 0);
});
test('KST daily snapshots compare observed values, preserve unknown metrics and keep the latest sample for each day', async (t) => {
  const s = setup(t);
  const saved = await s.add();
  await s.add('threads');
  assert.equal(await runCompetitorQueue(s.ctx), false);
  s.setFollowers(305);
  await s.call('POST', '/' + saved.id + '/sync');
  let result = await s.call('GET', '');
  assert.equal(result.history.length, 2);
  assert.equal(result.posts.find((p) => p.id === 'a').metrics.likes, undefined);
  assert.equal(result.posts.find((p) => p.id === 'a').metrics.comments, 0);
  assert.equal(result.posts.find((p) => p.id === 'b').metrics.views, 49);
  assert.deepEqual(result.posts.find((p) => p.id === 'tp').metrics, {});
  s.setTime('2026-01-19T01:02:00+09:00');
  s.setFollowers(322);
  assert.equal(await runCompetitorQueue(s.ctx), true);
  assert.equal(await runCompetitorQueue(s.ctx), true);
  assert.equal(await runCompetitorQueue(s.ctx), false);
  result = await s.call('GET', '?from=2026-01-18&to=2026-01-19');
  assert.equal(result.history.length, 4);
  assert.equal(result.rows.find((r) => r.channel === 'instagram').change, 17);
  assert.equal(result.rows.find((r) => r.channel === 'threads').change, 22);
  assert.equal(result.posts.length, 3);
  const only = await s.call('GET', '?format=video&sort=likes');
  assert.deepEqual(
    only.posts.map((p) => p.id),
    ['b'],
  );
  await assert.rejects(s.call('GET', '?from=2026-02-31&to=2026-03-01'), { status: 400 });
  s.deny();
  await assert.rejects(s.call('POST', '/' + saved.id + '/sync'), { status: 422 });
  result = await s.call('GET', '');
  assert.equal(result.rows.find((r) => r.id === saved.id).last.profile.metrics.followers, 322);
  assert.match(result.rows.find((r) => r.id === saved.id).error, /403/u);
});
test('only one overlapping collection runs for a target and exports reflect active filters and missing values', async (t) => {
  const s = setup(t);
  const saved = await s.add();
  let release;
  s.gate(new Promise((resolve) => (release = resolve)));
  const running = s.call('POST', '/' + saved.id + '/sync');
  await assert.rejects(s.call('POST', '/' + saved.id + '/sync'), { status: 409 });
  release();
  await running;
  const csv = await s.call('GET', '/export?file=csv');
  assert.match(Buffer.from(csv.base64, 'base64').toString(), /"'=4\+5"/);
  const json = JSON.parse(
    Buffer.from((await s.call('GET', '/export?file=json&format=video')).base64, 'base64').toString(),
  );
  assert.equal(json.posts.length, 1);
  assert.equal(json.posts[0].metrics.views, 49);
  const xlsx = await s.call('GET', '/export?file=xlsx');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(xlsx.base64, 'base64'));
  assert.deepEqual(
    book.worksheets.map((s) => s.name),
    ['게시물', '프로필 추세'],
  );
  assert.equal(book.worksheets[0].getCell('J2').value, null);
  assert.equal(book.worksheets[0].getCell('K2').value, 0);
});
