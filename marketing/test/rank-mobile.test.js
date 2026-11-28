import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { mobileResult } from '../server/rank-mobile.js';
import { prices, specFor } from '../server/billing-stripe.js';

const login = 'demo',
  password = 'fixture',
  day = 86_400_000;
const image = await readFile(new URL('../public/icon-192.png', import.meta.url));
const target = {
  keyword: '전시 공간',
  url: 'https://map.naver.com/p/entry/place/345',
  category: 'place',
  advertiser: '편집/팀',
  region: '서울',
};
async function open(t, extraEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rank-mobile-')),
    requests = [];
  const env = {
    DATAFORSEO_LOGIN: login,
    DATAFORSEO_PASSWORD: password,
    AI_API_KEY: 'test',
    AI_MODEL: 'fake',
    ...extraEnv,
  };
  const remote = randomUUID();
  const reply = (task) => Response.json({ status_code: 20000, tasks: [task] });
  let waiting = true;
  const request = async (raw, options) => {
    const url = new URL(raw);
    if (url.pathname.endsWith('chat/completions'))
      return Response.json({
        choices: [{ message: { content: '["전시 공간","전시공간","서울 전시"]' } }],
      });
    if (url.origin === 'https://openapi.naver.com') {
      const start = Number(url.searchParams.get('start'));
      return Response.json({ items: [{ link: 'https://blog.naver.com/editor/1' }], total: 1, start });
    }
    if (url.origin !== 'https://api.dataforseo.com') throw Error('Unexpected host');
    requests.push([url.pathname, options.method ?? 'GET']);
    if (url.pathname === '/cdn/s/sample') {
      assert.ok(!options.headers?.Authorization);
      return new Response(image);
    }
    assert.equal(
      options.headers.Authorization,
      'Basic ' + Buffer.from(login + ':' + password).toString('base64'),
    );
    if (url.pathname.endsWith('/task_post/')) {
      const [s] = JSON.parse(options.body);
      assert.equal(s.device, 'mobile');
      assert.equal(s.max_crawl_pages, 1);
      return reply({ id: remote, status_code: 20100 });
    }
    if (url.pathname.endsWith('/' + remote)) {
      if (waiting) {
        waiting = false;
        return reply({ id: remote, status_code: 40602 });
      }
      const items = [
        { type: 'paid', page: 1, url: 'https://example.test/other', rank_absolute: 1 },
        {
          type: 'paid',
          page: 1,
          url: 'https://m.place.naver.com/restaurant/345/home',
          rank_absolute: 2,
          title: '전시관',
        },
        { type: 'local_pack', page: 1, url: 'https://m.place.naver.com/place/111', rank_absolute: 3 },
        { type: 'local_pack', page: 1, cid: '345', rank_absolute: 4 },
      ];
      return reply({ id: remote, status_code: 20000, result: [{ items_count: items.length, items }] });
    }
    if (url.pathname.endsWith('/screenshot')) {
      assert.equal(JSON.parse(options.body)[0].task_id, remote);
      return reply({
        status_code: 20000,
        result: [{ items: [{ image: 'https://api.dataforseo.com/cdn/s/sample' }] }],
      });
    }
    throw Error('Unexpected path');
  };
  const app = createApp({ dataDir: dir, env, request, origin: 'http://127.0.0.1:0' });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function register(name) {
    const r = await fetch(base + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email: name + '@rank.test', password: 'test-for-ranks' }),
    });
    assert.equal(r.status, 200);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const session = await (await fetch(base + '/api/session', { headers: { cookie } })).json();
    const { id: ws } = session.workspaces[0];
    return {
      ws,
      user: session.user.id,
      call: (path, method = 'GET', body, workspace = ws) =>
        fetch(base + path, {
          method,
          headers: { cookie, 'X-Workspace-Id': workspace, 'Content-Type': 'application/json' },
          ...(body && { body: JSON.stringify(body) }),
        }),
    };
  }
  const owner = await register('owner'),
    other = await register('other');
  return {
    app,
    env,
    requests,
    owner,
    other,
    force: () => app.db.prepare('UPDATE rank_mobile SET next_at=0').run(),
  };
}

test('mobile Naver jobs recover delayed results, isolate proof bytes, export real ZIP and expire after 90 days', async (t) => {
  const { owner, other, app, force, requests } = await open(t);
  const post = async (url, method, body) => {
    const r = await owner.call(url, method, body);
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  const row = await post('/api/ranks', 'POST', target);
  assert.ok(row.nextAt);
  const url = '/api/ranks/' + row.id;
  assert.deepEqual(await post(url + '/capture', 'PUT', { enabled: true }), { enabled: true });
  const check = await post(url + '/check', 'POST', {});
  assert.equal(check.status, 'queued');
  assert.ok(check.mobileJob);
  assert.equal((await post(url + '/check', 'POST', {})).mobileJob, check.mobileJob);
  assert.equal(await app.runRankMobile(), true);
  force();
  await app.runRankMobile();
  force();
  await app.runRankMobile();
  await app.runRankMobile();
  const hist = await post(url + '/mobile-history');
  assert.equal(hist.records.length, 1);
  const c = hist.records[0];
  assert.equal(c.state, 'ready');
  assert.equal(c.hasCapture, 1);
  assert.equal(c.adRank, 2);
  assert.equal(c.localRank, 2);
  assert.equal(c.visible, 1);
  // The date table places today's mobile result in the last column; a place uses its section rank.
  const listed = (await post('/api/ranks')).targets.find((x) => x.id === row.id);
  assert.equal(listed.days.length, 6);
  assert.deepEqual(listed.days.at(-1), {
    date: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
    rank: 2,
    rankMeasured: true,
    ad: 2,
    adMeasured: true,
  });
  assert.ok(listed.days.slice(0, 5).every((d) => !d.rankMeasured && !d.adMeasured));
  assert.equal(requests.filter(([p]) => p.endsWith('task_post/')).length, 1);
  assert.equal(requests.filter(([p]) => p.endsWith('/screenshot')).length, 1);
  const file = '/api/ranks/evidence/' + c.id;
  const shot = await owner.call(file + '?download=1');
  assert.match(shot.headers.get('content-disposition'), /345_/);
  assert.deepEqual(Buffer.from(await shot.arrayBuffer()), image);
  assert.equal((await other.call(file)).status, 404);
  const archive = await owner.call('/api/ranks/evidence/archive');
  assert.equal(archive.status, 200);
  const zip = Buffer.from(await archive.arrayBuffer());
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.ok(zip.includes(image));
  assert.ok(zip.includes(Buffer.from('광고순위/345_')));
  assert.equal((await owner.call('/api/ranks/evidence/archive?from=2024-02-31')).status, 400);
  const csv = await post('/api/ranks/export?kind=history&format=csv');
  assert.match(Buffer.from(csv.base64, 'base64').toString(), /DataForSEO 네이버/);
  app.db.prepare('UPDATE rank_capture_images SET at=?').run(Date.now() - 90 * day);
  assert.equal((await owner.call(file)).status, 404);
  await app.runRankMobile();
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM rank_capture_images').get().n, 0);
  assert.equal((await post(url + '/mobile-history')).records[0].visible, 1);
});

test('free keyword slots survive target deletion, full capture needs a current paid entitlement, client ACL applies to HTTP', async (t) => {
  const { owner, other, app } = await open(t);
  const row = async (k) => (await owner.call('/api/ranks', 'POST', { ...target, keyword: k })).json();
  const set = (r, enabled) => owner.call('/api/ranks/' + r.id + '/capture', 'PUT', { enabled });
  for (const k of ['산책', '전시', '여행']) {
    const r = await row(k);
    assert.equal((await set(r, true)).status, 200);
    await set(r, false);
    await owner.call('/api/ranks/' + r.id, 'DELETE', { version: r.version });
  }
  const r = await row('서울');
  assert.equal((await set(r, true)).status, 402);
  const repeat = await row('산 책');
  assert.equal((await set(repeat, true)).status, 200);
  app.db
    .prepare(
      "UPDATE billing_org SET extras=?,paid_plan='pro',start=?,end=? WHERE org=(SELECT org FROM workspace_org WHERE workspace_id=?)",
    )
    .run('{"captures":1}', Date.now() - 1000, Date.now() + day, owner.ws);
  assert.equal((await (await owner.call('/api/ranks/' + r.id)).json()).captureEnabled, true);
  app.db
    .prepare(
      'UPDATE billing_org SET end=0 WHERE org=(SELECT org FROM workspace_org WHERE workspace_id=?)',
    )
    .run(owner.ws);
  assert.equal((await (await owner.call('/api/ranks/' + r.id)).json()).captureEnabled, false);
  app.db.prepare("INSERT INTO members VALUES(?,?,'client')").run(owner.ws, other.user);
  const access = '/api/team-admin/members/' + other.user + '/rank-access',
    client = (url, method, body) => other.call(url, method, body, owner.ws);
  assert.equal((await client('/api/ranks')).status, 403);
  assert.equal((await owner.call(access, 'PATCH', { expected: 'none', access: 'view' })).status, 200);
  assert.equal((await client('/api/ranks')).status, 200);
  assert.equal((await client('/api/ranks', 'POST', target)).status, 403);
  assert.equal((await owner.call(access, 'PATCH', { expected: 'view', access: 'manage' })).status, 200);
  assert.equal((await client('/api/ranks', 'POST', target)).status, 201);
  assert.equal((await client(access, 'PATCH', { expected: 'manage', access: 'none' })).status, 403);
  app.db.prepare('DELETE FROM members WHERE workspace_id=? AND user_id=?').run(owner.ws, other.user);
  assert.equal(app.db.prepare('SELECT count(*) n FROM client_rank_access').get().n, 0);
  const ai = await owner.call('/api/ranks/suggest', 'POST', {
    url: target.url,
    title: '동네 사진 전시관',
  });
  assert.deepEqual((await ai.json()).keywords, ['전시공간', '서울전시']);
});

test('a stale submission lease never repeats a paid task and a plan expiry stops scheduled provider calls', async (t) => {
  const { owner, app, requests } = await open(t);
  const row = await (await owner.call('/api/ranks', 'POST', target)).json();
  await owner.call('/api/ranks/' + row.id + '/check', 'POST', {});
  app.db.exec("UPDATE rank_mobile SET state='submitting',lease_until=0");
  await app.runRankMobile();
  assert.equal(app.db.prepare('SELECT state FROM rank_mobile').get().state, 'error');
  assert.equal(requests.length, 0);
  app.db
    .prepare(
      'UPDATE billing_org SET enrolled=1 WHERE org=(SELECT org FROM workspace_org WHERE workspace_id=?)',
    )
    .run(owner.ws);
  app.db.exec('UPDATE rank_targets SET next_at=0');
  assert.equal(await app.runRankQueue(), false);
  assert.equal((await owner.call('/api/ranks/' + row.id + '/check', 'POST', {})).status, 402);
});

test('partial provider pages cannot produce false absences and checkout accepts one configured capture add-on', () => {
  const partial = {
    items_count: 17,
    items: [{ page: 1, type: 'paid', rank_group: 4, url: target.url }],
  };
  assert.equal(mobileResult(target, partial).adRank, 4);
  assert.throws(() => mobileResult({ ...target, url: 'https://example.test/absent' }, partial), /일부/);
  assert.throws(() => mobileResult(target, { items_count: 2, items: null }), /형식/);
  assert.deepEqual(prices({ BILLING_PRICES: '{"captures":"price_jan","captures_year":"price_year"}' }), {
    captures: 'price_jan',
    captures_year: 'price_year',
  });
  assert.equal(specFor({ kind: 'subscription', plan: 'pro', captures: 1 }, {}).captures, 1);
  assert.throws(() => specFor({ kind: 'subscription', plan: 'pro', captures: 2 }, {}), /수량/);
});

test('manual mobile runs are limited per organization keyword and day, while a schedule reuses the day snapshot', async (t) => {
  const { owner, other, app } = await open(t);
  const jobs = () => app.db.prepare('SELECT count(*) n FROM rank_mobile').get().n;
  const check = async (id, who = owner) => who.call('/api/ranks/' + id + '/check', 'POST', {});
  const a = await (await owner.call('/api/ranks', 'POST', target)).json();
  const first = await (await check(a.id)).json();
  assert.ok(first.mobileJob);
  // A finished job is no longer pending; the hourly manual record must still return it.
  const finish = (id) => app.db.prepare("UPDATE rank_mobile SET state='done' WHERE target=?").run(id);
  finish(a.id);
  assert.equal((await (await check(a.id)).json()).mobileJob, first.mobileJob);
  // A duplicate target with the same normalized keyword cannot buy the same page again this hour.
  const twin = { ...target, keyword: '전시공간 ', url: 'https://map.naver.com/p/entry/place/999' };
  const b = await (await owner.call('/api/ranks', 'POST', twin)).json();
  const limited = await check(b.id);
  assert.equal(limited.status, 429);
  assert.match((await limited.json()).error, /한 시간/);
  assert.equal(jobs(), 1);
  // Another organization keeps its own allowance for the same keyword.
  const foreign = await (await other.call('/api/ranks', 'POST', target)).json();
  assert.equal((await check(foreign.id, other)).status, 200);
  assert.equal(jobs(), 2);
  app.db.exec('UPDATE rank_manual_runs SET requested=requested-3600001');
  assert.equal((await check(b.id)).status, 200);
  assert.equal(jobs(), 3);
  // A scheduled run on the same day reuses the manual snapshot instead of a second paid task.
  finish(b.id);
  finish(foreign.id);
  app.db.exec('UPDATE rank_targets SET next_at=4102444800000');
  app.db.prepare('UPDATE rank_targets SET next_at=0 WHERE id=?').run(a.id);
  assert.equal(await app.runRankQueue(), true);
  assert.equal(jobs(), 3);
  assert.ok(app.db.prepare('SELECT next_at FROM rank_targets WHERE id=?').get(a.id).next_at > Date.now());
  const org = app.db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(owner.ws).org;
  const insert = app.db.prepare('INSERT INTO rank_manual_runs VALUES(?,?,?,?)');
  for (let i = 0; i < 50; i++) insert.run(org, 'filler' + i, Date.now(), randomUUID());
  const c = await (await owner.call('/api/ranks', 'POST', { ...target, keyword: '새 전시' })).json();
  const capped = await check(c.id);
  assert.equal(capped.status, 429);
  assert.match((await capped.json()).error, /50회/);
  assert.equal(jobs(), 3);
});

test('a mobile rate limit still records the free Naver search API rank', async (t) => {
  const { owner, app } = await open(t, { NAVER_CLIENT_ID: 'id', NAVER_CLIENT_SECRET: 'secret' });
  const blog = { keyword: '전시 후기', url: 'https://blog.naver.com/editor/1', category: 'blog' };
  const a = await (await owner.call('/api/ranks', 'POST', blog)).json();
  const b = await (await owner.call('/api/ranks', 'POST', { ...blog, url: 'https://blog.naver.com/editor/2' })).json();
  assert.ok((await (await owner.call('/api/ranks/' + a.id + '/check', 'POST', {})).json()).mobileJob);
  const r = await owner.call('/api/ranks/' + b.id + '/check', 'POST', {});
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.status, 'missing');
  assert.equal(body.mobileJob, undefined);
  assert.match(body.mobileDetail, /한 시간/);
  assert.equal(app.db.prepare('SELECT count(*) n FROM rank_checks WHERE target_id=?').get(b.id).n, 1);
  assert.equal(app.db.prepare('SELECT lease_until FROM rank_targets WHERE id=?').get(b.id).lease_until, 0);
});

test('a failed manual mobile run of the same target can be retried without waiting an hour', async (t) => {
  const { owner, app } = await open(t);
  const row = await (await owner.call('/api/ranks', 'POST', target)).json();
  const check = async () => (await owner.call('/api/ranks/' + row.id + '/check', 'POST', {})).json();
  const first = (await check()).mobileJob;
  app.db.prepare("UPDATE rank_mobile SET state='error',detail='제공자 오류' WHERE id=?").run(first);
  const second = (await check()).mobileJob;
  assert.ok(second);
  assert.notEqual(second, first);
  assert.equal(app.db.prepare('SELECT count(*) n FROM rank_manual_runs').get().n, 2);
});
