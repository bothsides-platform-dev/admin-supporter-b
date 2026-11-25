import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { initPosts, handlePosts } from '../server/posts.js';
import { initAccess } from '../server/access.js';
import { initSocial, runDue, seal, socialRoute, validateSchedule } from '../server/social.js';
import { handleApprovals } from '../server/approvals.js';

function setup(t, channel = 'threads') {
  const db = new DatabaseSync(':memory:'),
    key = randomBytes(32);
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  initAccess(db);
  initPosts(db);
  initSocial(db);
  db.exec(
    "INSERT INTO workspaces VALUES('ws','팀'); INSERT INTO users VALUES('author','a@test.local','저자','unused'),('boss','b@test.local','담당','unused'); INSERT INTO members VALUES('ws','author','owner'),('ws','boss','member')",
  );
  db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)').run(
    'acct',
    'ws',
    channel,
    'external',
    '테스트',
    seal({ access: 'fixture-only' }, key),
  );
  const ctx = {
    db,
    key,
    workspaceId: 'ws',
    user: { id: 'author' },
    role: 'owner',
    validateSchedule: (data) => validateSchedule(db, data, 'https://app.test'),
  };
  const posts = (body, path = '/api/posts', method = 'POST') => {
    let result;
    handlePosts({
      ...ctx,
      body,
      method,
      pathname: path,
      send: (status, data) => (result = { status, data }),
    });
    return result;
  };
  const make = (options, extra = {}) =>
    posts({
      text: '첫 글',
      targets: [{ channel, accountId: 'acct', options }],
      status: 'scheduled',
      publishNow: true,
      ...extra,
    });
  const report = async () => {
    let res;
    await socialRoute({
      ...ctx,
      pathname: '/api/deliveries',
      method: 'GET',
      send: (_, data) => (res = data),
    });
    return res[0];
  };
  return { db, ctx, posts, make, report };
}

test('Threads chains connect published ids in order, attach per-part topics and list all receipts', async (t) => {
  const { ctx, make, report } = setup(t);
  const calls = [];
  ctx.request = async (raw, opts) => {
    const u = new URL(raw),
      body = Object.fromEntries(opts.body ?? []);
    calls.push({ path: u.pathname, body });
    if (u.searchParams.get('fields') === 'status') return Response.json({ status: 'FINISHED' });
    return Response.json({
      id: u.pathname.endsWith('threads_publish') ? 'P' + calls.length : 'C' + calls.length,
    });
  };
  const res = make({
    topicTag: '한국 홍보',
    replies: [
      {
        text: '두 번째',
        topicTag: '사진',
        media: [{ type: 'image', url: 'https://example.com/image.jpg' }],
      },
      { text: '마지막' },
    ],
  });
  assert.equal(res.status, 201);
  assert.equal(await runDue(ctx), true);
  const create = calls.filter((x) => x.path.endsWith('/threads'));
  assert.equal(create[0].body.topic_tag, '한국 홍보');
  assert.equal(create[0].body.reply_to_id, undefined);
  assert.deepEqual(create[1].body, {
    text: '두 번째',
    media_type: 'IMAGE',
    image_url: 'https://example.com/image.jpg',
    reply_to_id: 'P2',
    topic_tag: '사진',
  });
  assert.equal(create[2].body.reply_to_id, 'P5');
  const d = await report();
  assert.equal(d.externalId, 'P2');
  assert.equal(d.status, 'sent');
  assert.deepEqual(
    d.parts.map((p) => [p.position, p.state, p.externalId]),
    [
      [1, 'sent', 'P2'],
      [2, 'sent', 'P5'],
      [3, 'sent', 'P7'],
    ],
  );
  assert.equal(await runDue(ctx), false);
});

test('X community post and replies send the immediate parent; ambiguous acceptance stops the chain without retry', async (t) => {
  const { db, ctx, make, report } = setup(t, 'x');
  const calls = [];
  ctx.request = async (url, opts) => {
    assert.equal(String(url), 'https://api.x.com/2/tweets');
    calls.push(JSON.parse(opts.body));
    if (calls.length === 3) throw Error('response lost');
    return Response.json({ data: { id: String(90 + calls.length) } });
  };
  const res = make({
    communityId: '1234567890123456789',
    replies: [{ text: '둘' }, { text: '셋' }, { text: '넷' }],
  });
  assert.equal(res.status, 201);
  await runDue(ctx);
  assert.deepEqual(calls, [
    { text: '첫 글', community_id: '1234567890123456789' },
    { text: '둘', reply: { in_reply_to_tweet_id: '91' } },
    { text: '셋', reply: { in_reply_to_tweet_id: '92' } },
  ]);
  const d = await report();
  assert.equal(d.status, 'unknown');
  assert.equal(d.externalId, '91');
  assert.match(d.message, /2\/4/);
  assert.deepEqual(
    d.parts.map((p) => p.state),
    ['sent', 'sent', 'unknown', 'pending'],
  );
  assert.equal(db.prepare('SELECT status FROM posts WHERE id=?').get(res.data.id).status, 'failed');
  assert.equal(await runDue(ctx), false);
});

test('stale worker restarts only after a durable part boundary and never duplicates an in-flight part', async (t) => {
  const { db, ctx, make, report } = setup(t, 'x');
  const calls = [];
  ctx.request = async (_, opts) => {
    calls.push(JSON.parse(opts.body));
    return Response.json({ data: { id: '102' } });
  };
  async function simulate(state, reqId) {
    const { data: row } = make({ replies: [{ text: '둘' }] }, { requestId: reqId });
    db.prepare("UPDATE posts SET status='publishing',updated_at='2000-01-01' WHERE id=?").run(row.id);
    db.prepare("INSERT INTO deliveries VALUES(?,'acct','sending','101',NULL,0)").run(row.id);
    db.prepare("INSERT INTO thread_parts VALUES(?,'acct',0,'sent','101','expired')").run(row.id);
    db.prepare("INSERT INTO thread_parts VALUES(?,'acct',1,?,NULL,'expired')").run(row.id, state);
    await runDue(ctx);
    return row;
  }
  const safe = await simulate('pending', 'safe');
  assert.equal(db.prepare('SELECT status FROM posts WHERE id=?').get(safe.id).status, 'published');
  assert.deepEqual(calls, [{ text: '둘', reply: { in_reply_to_tweet_id: '101' } }]);
  const unsafe = await simulate('sending', 'ambiguous');
  assert.equal(db.prepare('SELECT status FROM posts WHERE id=?').get(unsafe.id).status, 'failed');
  assert.equal(
    db.prepare('SELECT state FROM thread_parts WHERE post_id=? AND position=1').get(unsafe.id).state,
    'unknown',
  );
  assert.equal(calls.length, 1);
});

test('limits include the first post, invalid options are rejected, approvals cover replies and recurring chains cannot be scheduled', (t) => {
  const { db, ctx, posts, make } = setup(t);
  const replies = (n) => Array.from({ length: n }, (_, i) => ({ text: '글' + i }));
  assert.equal(make({ replies: replies(14) }).status, 201);
  assert.equal(make({ replies: replies(15) }).status, 400);
  assert.equal(make({ topicTag: 'a.b' }).status, 400);
  assert.equal(make({ topicTag: '가'.repeat(51) }).status, 400);
  assert.equal(make({ communityId: '123' }).status, 400);
  assert.equal(make({ replies: [{ text: '가'.repeat(501) }] }).status, 400);
  assert.equal(make({ replies: [{}] }).status, 400);
  assert.equal(
    make(
      { replies: [{ text: '답' }] },
      {
        publishNow: false,
        scheduledAt: new Date(Date.now() + 86400000).toISOString(),
        repeat: { unit: 'day', interval: 1, count: 3, timeZone: 'Asia/Seoul' },
      },
    ).status,
    400,
  );
  const x = (options) =>
    posts({ text: '원고', targets: [{ channel: 'x', options }], status: 'template' }, '/api/templates');
  assert.equal(x({ communityId: '1.2' }).status, 400);
  assert.equal(x({ replies: replies(25) }).status, 400);
  const template = x({ replies: replies(24), communityId: '42' });
  assert.equal(template.status, 201);
  assert.equal(template.data.targets[0].options.replies.length, 24);
  handleApprovals({
    ...ctx,
    method: 'PATCH',
    pathname: '/api/approvals/settings',
    body: { mode: 'one', approvers: ['boss'], version: 0 },
    send: () => {},
  });
  const submitted = make(
    { replies: [{ text: '두 번째' }] },
    { publishNow: false, scheduledAt: new Date(Date.now() + 86400000).toISOString() },
  ).data;
  assert.equal(submitted.status, 'pending_approval');
  const item = db.prepare('SELECT id,version FROM approval_items WHERE post_id=?').get(submitted.id);
  handleApprovals({
    ...ctx,
    user: { id: 'boss' },
    role: 'member',
    method: 'POST',
    pathname: '/api/approvals/' + item.id + '/decision',
    body: { version: item.version, action: 'approve' },
    send: () => {},
  });
  const approved = posts({}, '/api/posts/' + submitted.id, 'GET').data;
  assert.equal(approved.status, 'scheduled');
  assert.equal(
    posts(
      {
        targets: [
          { channel: 'threads', accountId: 'acct', options: { replies: [{ text: '바뀐 원고' }] } },
        ],
        version: approved.version,
      },
      '/api/posts/' + approved.id,
      'PATCH',
    ).data.status,
    'pending_approval',
  );
});
