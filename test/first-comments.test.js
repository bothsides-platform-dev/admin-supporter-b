import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { initPosts } from '../server/posts.js';
import { initSocial, seal, validateSchedule } from '../server/social.js';
import { initLibrary } from '../server/library.js';
import { initFirstComments, runFirstComments, handleFirstComments } from '../server/first-comments.js';
import { firstCommentIssue, targetIssue } from '../public/post-channels.js';

function setup(t, respond) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON;CREATE TABLE workspaces(id TEXT PRIMARY KEY);INSERT INTO workspaces VALUES('ws'),('other');");
  initSocial(db);
  initPosts(db);
  initLibrary(db);
  initFirstComments(db);
  const key = randomBytes(32);
  const add = db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)');
  for (const [id, channel, external, token] of [
    ['ig', 'instagram', 'ig-user', { access: 'user-token', page: 'page-token' }],
    ['fb', 'facebook', 'page-1', { access: 'fb-page-token' }],
    ['yt', 'youtube', 'channel-1', { access: 'yt-token' }],
    ['li', 'linkedin', 'person-1', { access: 'li-token' }],
    ['org', 'linkedin', 'urn:li:organization:5', { access: 'org-token' }],
    ['tt', 'tiktok', 'open-1', { access: 'tt-token' }],
  ])
    add.run(id, 'ws', channel, external, id, seal(token, key));
  const calls = [];
  const ctx = {
    db,
    key,
    env: {},
    request: async (raw, opts) => {
      const url = new URL(raw);
      calls.push({ url, opts, body: opts.body });
      return respond(url, opts, calls.length);
    },
  };
  const post = (id, targets) =>
    db
      .prepare(
        "INSERT INTO posts(id,workspace_id,title,text,targets,status,created_at,updated_at) VALUES(?,'ws','','본문',?,'publishing','now','now')",
      )
      .run(id, JSON.stringify(targets));
  const sent = (postId, account, external) => {
    db.prepare("INSERT INTO deliveries VALUES(?,?,'sending',NULL,NULL,?)").run(postId, account, Date.now());
    db.prepare("UPDATE deliveries SET status='sent',external_id=?,updated=? WHERE post_id=? AND account_id=?").run(
      external,
      Date.now(),
      postId,
      account,
    );
  };
  const rows = () =>
    db
      .prepare('SELECT post_id,account_id,state,remote,detail FROM first_comments ORDER BY post_id,account_id')
      .all()
      .map((r) => ({ ...r }));
  const drain = async () => {
    let n = 0;
    while (await runFirstComments(ctx)) n++;
    return n;
  };
  return { db, ctx, calls, post, sent, rows, drain };
}
const comment = (channel, accountId, text, options = {}) => ({
  channel,
  accountId,
  options: { ...options, firstComment: text },
});

test('each channel receives exactly one first comment on the confirmed post ID, and only eligible targets are queued', async (t) => {
  const f = setup(t, (url) => {
    if (url.hostname === 'graph.facebook.com') return Response.json({ id: 'meta-' + url.pathname.split('/')[2] });
    if (url.hostname === 'www.googleapis.com') return Response.json({ id: 'yt-comment' });
    if (url.hostname === 'api.linkedin.com')
      return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:comment:(post,9)' } });
    throw Error('unexpected ' + url);
  });
  f.post('p1', [
    comment('instagram', 'ig', '링크는 프로필에 있어요'),
    comment('facebook', 'fb', '페이지 댓글'),
    comment('youtube', 'yt', '영상 댓글'),
    comment('linkedin', 'li', '개인 댓글'),
    comment('linkedin', 'org', '회사 댓글'),
    { channel: 'tiktok', accountId: 'tt', options: { firstComment: '지원 안 함' } },
  ]);
  f.post('p2', [{ channel: 'instagram', accountId: 'ig' }, comment('facebook', 'fb', '   ')]);
  for (const [account, id] of [
    ['ig', '17890'],
    ['fb', 'page-1_55'],
    ['yt', 'video-1'],
    ['li', 'urn:li:share:1'],
    ['org', 'urn:li:ugcPost:2'],
    ['tt', 'tiktok-1'],
  ])
    f.sent('p1', account, id);
  f.sent('p2', 'ig', '17891');
  f.sent('p2', 'fb', 'page-1_56');
  assert.deepEqual(
    f.rows().map((r) => [r.post_id, r.account_id, r.state]),
    ['fb', 'ig', 'li', 'org', 'yt'].map((a) => ['p1', a, 'queued']),
  );
  assert.equal(await f.drain(), 5);
  assert.deepEqual(
    f.rows().map((r) => [r.account_id, r.state, r.remote]),
    [
      ['fb', 'sent', 'meta-page-1_55'],
      ['ig', 'sent', 'meta-17890'],
      ['li', 'sent', 'urn:li:comment:(post,9)'],
      ['org', 'sent', 'urn:li:comment:(post,9)'],
      ['yt', 'sent', 'yt-comment'],
    ],
  );
  const by = (host, path) => f.calls.find((c) => c.url.hostname === host && c.url.pathname.includes(path));
  const ig = by('graph.facebook.com', '/17890/comments');
  assert.equal(ig.opts.headers.Authorization, 'Bearer page-token');
  assert.equal(ig.body.get('message'), '링크는 프로필에 있어요');
  assert.equal(by('graph.facebook.com', '/page-1_55/comments').opts.headers.Authorization, 'Bearer fb-page-token');
  const yt = by('www.googleapis.com', '/youtube/v3/commentThreads');
  assert.deepEqual(JSON.parse(yt.body), {
    snippet: {
      channelId: 'channel-1',
      videoId: 'video-1',
      topLevelComment: { snippet: { textOriginal: '영상 댓글' } },
    },
  });
  const person = by('api.linkedin.com', encodeURIComponent('urn:li:share:1'));
  assert.deepEqual(JSON.parse(person.body), {
    actor: 'urn:li:person:person-1',
    object: 'urn:li:share:1',
    message: { text: '개인 댓글' },
  });
  assert.equal(person.opts.headers['X-Restli-Protocol-Version'], '2.0.0');
  assert.equal(JSON.parse(by('api.linkedin.com', encodeURIComponent('urn:li:ugcPost:2')).body).actor, 'urn:li:organization:5');
  // A repeated receipt update neither queues nor sends the comment again.
  f.db.exec("UPDATE deliveries SET status='sent',updated=updated+1");
  assert.equal(await f.drain(), 0);
  assert.equal(f.calls.length, 5);
});

test('rejections fail, lost responses stay unconfirmed until a person confirms, and moved accounts or missing IDs send nothing', async (t) => {
  let mode = 'reject';
  const f = setup(t, () => {
    if (mode === 'reject') return new Response('{}', { status: 403 });
    if (mode === 'lost') throw Error('socket closed');
    return Response.json({ id: 'retried' });
  });
  f.post('p', [comment('instagram', 'ig', '첫 댓글'), comment('facebook', 'fb', '두 번째'), comment('youtube', 'yt', '세 번째')]);
  f.sent('p', 'ig', '1');
  await f.drain();
  let [ig] = f.rows();
  assert.equal(ig.state, 'failed');
  assert.match(ig.detail, /HTTP 403/);
  const route = (body, role = 'owner') => {
    let out;
    handleFirstComments({
      db: f.db,
      workspaceId: 'ws',
      role,
      pathname: '/api/first-comments/retry',
      method: 'POST',
      body,
      send: (status, data) => (out = { status, data }),
    });
    return out;
  };
  assert.throws(() => route({ post: 'p', account: 'ig' }, 'client'), { status: 403 });
  assert.equal(route({ post: 'p', account: 'ig' }).status, 202);
  mode = 'lost';
  await f.drain();
  [ig] = f.rows();
  assert.equal(ig.state, 'unknown');
  assert.throws(() => route({ post: 'p', account: 'ig' }), { status: 409 });
  assert.equal(route({ post: 'p', account: 'ig', confirmUnknown: true }).status, 202);
  mode = 'ok';
  await f.drain();
  assert.deepEqual([f.rows()[0].state, f.rows()[0].remote], ['sent', 'retried']);
  assert.throws(() => route({ post: 'p', account: 'ig' }), { status: 409 });
  const before = f.calls.length;
  // An account moved to another workspace is cancelled; a post confirmed without an ID fails.
  f.sent('p', 'fb', '2');
  f.db.exec("UPDATE social_accounts SET workspace_id='other' WHERE id='fb'");
  f.db.prepare("INSERT INTO deliveries VALUES('p','yt','sent',NULL,NULL,?)").run(Date.now());
  await f.drain();
  const states = Object.fromEntries(f.rows().map((r) => [r.account_id, [r.state, r.detail]]));
  assert.equal(states.fb[0], 'cancelled');
  assert.deepEqual(states.yt, ['failed', '채널에서 게시물 ID를 받지 못해 첫 댓글을 달 수 없습니다.']);
  assert.equal(f.calls.length, before);
  // A worker that stopped mid-request leaves an unconfirmed comment, never a resend.
  f.db.exec("UPDATE first_comments SET state='sending',updated=0 WHERE account_id='ig'");
  assert.equal(await f.drain(), 0);
  assert.equal(f.rows().find((r) => r.account_id === 'ig').state, 'unknown');
});

test('first comments are limited to supported formats, lengths and permissions', (t) => {
  assert.equal(firstCommentIssue(comment('instagram', 'ig', '좋아요')), '');
  assert.match(firstCommentIssue(comment('instagram', 'ig', '좋아요', { postType: 'story' })), /스토리/);
  assert.match(firstCommentIssue(comment('youtube', 'yt', '안녕', { madeForKids: true })), /아동용/);
  assert.match(firstCommentIssue(comment('youtube', 'yt', '안녕', { privacyStatus: 'private' })), /비공개/);
  assert.equal(firstCommentIssue(comment('youtube', 'yt', '안녕', { privacyStatus: 'unlisted' })), '');
  assert.match(firstCommentIssue(comment('tiktok', 'tt', '안녕')), /TikTok/);
  assert.match(firstCommentIssue(comment('linkedin', 'li', '가'.repeat(1251))), /1,250자/);
  assert.equal(firstCommentIssue(comment('linkedin', 'li', '가'.repeat(1250))), '');
  assert.match(targetIssue(comment('linkedin', 'li', ' '), '본문'), /첫 댓글 내용/);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY);INSERT INTO workspaces VALUES('ws');");
  initSocial(db);
  db.prepare("INSERT INTO social_accounts VALUES('ig','ws','instagram','u','ig','x'),('li','ws','linkedin','p','li','x')").run();
  const input = (target) => ({ workspaceId: 'ws', targets: [target], text: '본문' });
  assert.match(validateSchedule(db, input(comment('instagram', 'ig', '댓글')), 'https://x.example', {}), /SOCIAL_INBOX=1/);
  assert.equal(validateSchedule(db, input(comment('linkedin', 'li', '댓글')), 'https://x.example', {}), null);
});

test('a Coupang Partners link in a first comment is disclosed in the post and in the sent comment', async (t) => {
  const { disclosedTarget } = await import('../public/coupang.js');
  const link = 'https://link.coupang.com/a/abc123';
  const shown = disclosedTarget(comment('instagram', 'ig', '구매는 ' + link), '새 가방 소개', 'short');
  assert.equal(shown.text, '[광고] 새 가방 소개');
  assert.equal(shown.options.firstComment, '[광고] 구매는 ' + link);
  const f = setup(t, () => Response.json({ id: 'c1' }));
  f.post('p', [comment('instagram', 'ig', '구매는 ' + link)]);
  f.db.exec("UPDATE posts SET coupang_disclosure='standard'");
  f.sent('p', 'ig', '42');
  await f.drain();
  assert.match(f.calls[0].body.get('message'), /^이 포스팅은 쿠팡 파트너스 활동의 일환으로.*\n\n구매는 https:\/\/link\.coupang\.com\/a\/abc123$/su);
});
