import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initAccess } from '../server/access.js';
import { initPosts, handlePosts } from '../server/posts.js';
import { initSocial } from '../server/social.js';
import { initAnalytics } from '../server/analytics.js';
import { initReposts, handleReposts, runRepostQueue } from '../server/reposts.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  initAccess(db);
  initPosts(db);
  initSocial(db);
  initAnalytics(db);
  initReposts(db);
  db.exec("INSERT INTO workspaces VALUES('w','작성팀'),('other','다른 팀')");
  const sent = [];
  function add(channel, id) {
    db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)').run(
      id,
      'w',
      channel,
      'external-' + id,
      '계정',
      'fixture',
    );
    return { accountId: id, channel, options: { repostMinutes: 0 } };
  }
  const ctx = {
    db,
    env: {},
    workspaceId: 'w',
    role: 'owner',
    accountToken: async () => 'fixture',
    request: async (url, opts) => {
      if (opts.method === 'GET' || !opts.method)
        return Response.json({ id: 'reshare', reposted_post: { id: 'post-threads' } });
      sent.push({ url, body: opts.body && JSON.parse(opts.body) });
      if (url.includes('linkedin.com'))
        return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:res' } });
      return Response.json(
        url.includes('api.x.com') ? { data: { retweeted: true } } : { id: 'reshare' },
      );
    },
  };
  async function post(targets) {
    let response, status;
    await handlePosts({
      ...ctx,
      method: 'POST',
      pathname: '/api/posts',
      body: { text: '새 소식', targets, status: 'draft' },
      send: (s, r) => {
        status = s;
        response = r;
      },
    });
    return { status, response };
  }
  return { db, ctx, sent, add, post };
}

test('a posted receipt schedules an approved reshare once per account, validates output, and allows cancelling a future reshare', async (t) => {
  const { db, ctx, sent, add, post } = fixture(t);
  const targets = ['threads', 'x', 'linkedin'].map((c) => add(c, c));
  const { status, response } = await post(targets);
  assert.equal(status, 201);
  for (const a of targets)
    db.prepare("INSERT INTO deliveries VALUES(?,?,'sent',?,NULL,?)").run(
      response.id,
      a.accountId,
      a.channel === 'linkedin' ? 'urn:li:share:987' : 'post-' + a.channel,
      Date.now() - 1000,
    );
  db.prepare("UPDATE deliveries SET status='sent' WHERE post_id=?").run(response.id);
  while (await runRepostQueue(ctx)) {}
  assert.equal(sent.length, 3);
  assert.equal(db.prepare("SELECT count(*) n FROM repost_jobs WHERE status='sent'").get().n, 3);
  assert.deepEqual(sent.find((r) => r.url.includes('api.x.com')).body, { tweet_id: 'post-x' });
  assert.equal(
    sent.find((r) => r.url.includes('linkedin')).body.reshareContext.parent,
    'urn:li:share:987',
  );
  const next = await post([{ ...targets[1], options: { repostMinutes: 60 } }]);
  db.prepare("INSERT INTO deliveries VALUES(?,?,'sent','next',NULL,?)").run(
    next.response.id,
    'x',
    Date.now(),
  );
  assert.equal(await runRepostQueue(ctx), false);
  const cancel = {
    ...ctx,
    method: 'POST',
    pathname: '/api/reposts/cancel',
    body: { post: next.response.id, account: 'x' },
    send() {},
  };
  assert.throws(() => handleReposts({ ...cancel, workspaceId: 'other' }), { status: 409 });
  assert.equal(handleReposts(cancel), true);
  assert.equal(
    db.prepare('SELECT status FROM repost_jobs WHERE post=?').get(next.response.id).status,
    'cancelled',
  );
});

test('a missing delivery receipt and lost repost acknowledgement never cause a second external send', async (t) => {
  const { db, ctx, add, post } = fixture(t);
  const x = add('x', 'x'),
    { response } = await post([x]);
  db.prepare("INSERT INTO deliveries VALUES(?,?,'unknown',NULL,NULL,?)").run(
    response.id,
    'x',
    Date.now(),
  );
  assert.equal(await runRepostQueue(ctx), false);
  db.prepare("UPDATE deliveries SET status='sent',external_id='original'").run();
  let calls = 0;
  ctx.request = async () => {
    calls++;
    throw Error('connection ended');
  };
  assert.equal(await runRepostQueue(ctx), true);
  assert.equal(await runRepostQueue(ctx), false);
  assert.equal(calls, 1);
  assert.equal(db.prepare('SELECT status FROM repost_jobs').get().status, 'unknown');
});

test('time recommendations aggregate the selected accounts’ measured hours and distinguish missing data', (t) => {
  const { db, ctx, add } = fixture(t);
  add('x', 'x');
  const params = {
    ...ctx,
    method: 'POST',
    pathname: '/api/schedule/recommend',
    body: { accountIds: ['x'], timezone: 'Asia/Seoul' },
  };
  function result() {
    let out;
    handleReposts({ ...params, send: (_, r) => (out = r) });
    return out.recommendation;
  }
  assert.equal(result(), null);
  const time = Date.now() - 10 * 86400000;
  db.prepare("INSERT INTO analytics_posts VALUES('x','measured','글',?,'text',?,?)").run(
    time,
    JSON.stringify({ likes: 5, comments: 1 }),
    Date.now(),
  );
  const r = result();
  assert.equal(r.samples, 1);
  assert.equal(r.average, 6);
  assert.ok(Date.parse(r.scheduledAt) > Date.now());
  params.workspaceId = 'other';
  assert.throws(result, { status: 404 });
});
