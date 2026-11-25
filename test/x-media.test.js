import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createApp } from '../server/app.js';
import { accessToken, initSocial, seal, validateSchedule } from '../server/social.js';
import { storeMedia } from '../server/library.js';
import { handlePosts } from '../server/posts.js';
import { handleApprovals } from '../server/approvals.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WZkAAAAASUVORK5CYII=',
  'base64',
);
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0xff, 0xd9]);

async function fixture(t, request) {
  const dataDir = await mkdtemp(join(tmpdir(), 'x-media-'));
  const config = { dataDir, env: {}, request };
  let app = createApp(config);
  t.after(async () => {
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const key = await readFile(join(dataDir, 'credential.key'));
  app.db.exec(`INSERT INTO workspaces VALUES('ws','편집팀'),('other','다른 팀');
    INSERT INTO users VALUES('author','a@example.test','작성자','unused'),('boss','b@example.test','승인자','unused');
    INSERT INTO members VALUES('ws','author','owner'),('ws','boss','member')`);
  app.db
    .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
    .run('acct', 'ws', 'x', '101', '편집팀', seal({ access: 'user-token' }, key));
  const ctx = () => ({
    db: app.db,
    key,
    dataDir,
    env: {},
    request,
    workspaceId: 'ws',
    user: { id: 'author' },
    role: 'owner',
    validateSchedule: (p) => validateSchedule(app.db, p, 'http://localhost'),
  });
  function call(pathname, body, method = 'POST', extra = {}) {
    let res;
    const handler = pathname.startsWith('/api/approvals') ? handleApprovals : handlePosts;
    handler({
      ...ctx(),
      body,
      pathname,
      method,
      ...extra,
      send: (status, data) => (res = { status, data }),
    });
    return res;
  }
  return {
    get app() {
      return app;
    },
    ctx,
    call,
    restart() {
      app.close();
      app = createApp(config);
    },
    save: (bytes, mime, workspaceId = 'ws') =>
      storeMedia({ ...ctx(), workspaceId }, Readable.from([bytes]), { name: '첨부 파일', mime }),
    post: (media, options, extra = {}) =>
      call('/api/posts', {
        status: 'scheduled',
        publishNow: true,
        text: '',
        targets: [{ channel: 'x', accountId: 'acct', media, options }],
        ...extra,
      }),
    grant: () => app.db.exec("INSERT OR IGNORE INTO x_media_grants VALUES('acct')"),
  };
}

test('X validates local media for root and replies and retains text-only publishing for pre-upgrade grants', async (t) => {
  const f = await fixture(t, async () => Response.json({ data: { id: '101' } }));
  const pic = { type: 'image', mediaId: (await f.save(png, 'image/png')).id };
  const foreign = { type: 'image', mediaId: (await f.save(png, 'image/png', 'other')).id };
  const document = {
    type: 'document',
    mediaId: (await f.save(Buffer.from('%PDF-1.4'), 'application/pdf')).id,
  };
  const gif = { type: 'gif', mediaId: (await f.save(Buffer.from('GIF89a'), 'image/gif')).id };
  assert.equal(f.post([pic], {}, { status: 'draft', publishNow: false }).status, 201);
  assert.match(f.post([pic]).data.error, /권한을 다시 승인/);
  assert.equal(f.post([], {}, { text: '기존 텍스트' }).status, 201);
  await f.app.runDue();
  f.grant();
  assert.match(f.post([foreign]).data.error, /워크스페이스/);
  assert.match(f.post([{ type: 'image', url: 'https://example.com/pic.png' }]).data.error, /라이브러리/);
  assert.match(f.post([document]).data.error, /라이브러리/);
  assert.match(f.post([pic, pic]).data.error, /두 번/);
  assert.match(f.post([pic], { replies: [{ text: '', media: [pic, gif] }] }).data.error, /2번째 글/);
  assert.match(f.post(Array(5).fill(pic)).data.error, /4장/);
  f.app.db.prepare('UPDATE media SET size=? WHERE id=?').run(5 * 1024 * 1024 + 1, pic.mediaId);
  assert.match(f.post([pic]).data.error, /5MB/);
  const { key } = f.ctx();
  f.app.db
    .prepare("UPDATE social_accounts SET credentials=? WHERE id='acct'")
    .run(seal({ access: 'old', refresh: 'refresh', expires: 1 }, key));
  await accessToken(
    {
      ...f.ctx(),
      request: async () => Response.json({ access_token: 'refreshed', scope: 'tweet.read tweet.write' }),
    },
    f.app.db.prepare('SELECT * FROM social_accounts').get(),
  );
  assert.equal(f.app.db.prepare('SELECT * FROM x_media_grants').get(), undefined);
});

test('approved X photo thread uploads in order, resumes a pending reply video after restart and never publishes twice', async (t) => {
  const tweets = [],
    sessions = new Map();
  let polls = 0;
  const mock = async (raw, opts) => {
    const u = new URL(raw);
    assert.equal(u.origin, 'https://api.x.com');
    assert.equal(opts.headers.Authorization, 'Bearer user-token');
    if (u.pathname.endsWith('/initialize')) {
      const id = String(1880028106020515840n + BigInt(sessions.size));
      sessions.set(id, { ...JSON.parse(opts.body), chunks: [] });
      return Response.json({ data: { id, expires_after_secs: 86400 } });
    }
    if (u.pathname.endsWith('/append')) {
      const session = sessions.get(u.pathname.split('/')[4]);
      const form = await new Request(raw, opts).formData();
      assert.equal(form.get('segment_index'), String(session.chunks.length));
      session.chunks.push(Buffer.from(await form.get('media').arrayBuffer()));
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith('/finalize')) {
      const id = u.pathname.split('/')[4],
        video = sessions.get(id).media_category === 'tweet_video';
      return Response.json({
        data: { id, ...(video ? { processing_info: { state: 'pending', check_after_secs: 30 } } : {}) },
      });
    }
    if (u.pathname.endsWith('/upload')) {
      assert.equal(u.searchParams.get('command'), 'STATUS');
      const id = u.searchParams.get('media_id');
      assert.ok(sessions.has(id));
      if (++polls === 1) return new Response(null, { status: 503 });
      return Response.json({
        data: {
          id,
          processing_info: { state: polls === 2 ? 'in_progress' : 'succeeded', check_after_secs: 30 },
        },
      });
    }
    assert.equal(u.pathname, '/2/tweets');
    tweets.push(JSON.parse(opts.body));
    return Response.json({ data: { id: String(tweets.length + 100) } });
  };
  const f = await fixture(t, mock);
  f.grant();
  const videoBytes = Buffer.alloc(4 * 1024 * 1024 + 130, 47);
  videoBytes.write('ftypisom', 4);
  const photo1 = { mediaId: (await f.save(png, 'image/png')).id, type: 'image' };
  const photo2 = { mediaId: (await f.save(jpg, 'image/jpeg')).id, type: 'image' };
  const vid = { mediaId: (await f.save(videoBytes, 'video/mp4')).id, type: 'video' };
  f.call('/api/approvals/settings', { mode: 'one', approvers: ['boss'], version: 0 }, 'PATCH');
  const post = f.post([photo1, photo2], {
    communityId: '101',
    replies: [{ text: '동영상', media: [vid] }],
  }).data;
  assert.equal(post.status, 'pending_approval');
  assert.equal(await f.app.runDue(), false);
  const approval = f.call('/api/approvals', {}, 'GET').data.items[0];
  assert.deepEqual(approval.current.media, [photo1, photo2]);
  assert.deepEqual(approval.current.options.replies[0].media, [vid]);
  f.call(
    '/api/approvals/' + approval.id + '/decision',
    { version: approval.version, action: 'approve', publishNow: true },
    'POST',
    { user: { id: 'boss' }, role: 'member' },
  );
  assert.equal(await f.app.runDue(), true);
  const [first, second, third] = sessions.keys();
  assert.deepEqual(tweets, [{ media: { media_ids: [first, second] }, community_id: '101' }]);
  assert.deepEqual(sessions.get(first).chunks, [png]);
  assert.deepEqual(sessions.get(second).chunks, [jpg]);
  assert.equal(sessions.get(third).total_bytes, videoBytes.length);
  assert.deepEqual(
    sessions.get(third).chunks.map((b) => b.length),
    [4 * 1024 * 1024, 130],
  );
  assert.deepEqual(Buffer.concat(sessions.get(third).chunks), videoBytes);
  assert.equal(
    f.app.db.prepare('SELECT status FROM posts WHERE id=?').get(post.id).status,
    'publishing',
  );
  assert.equal(await f.app.runDue(), false);
  f.restart();
  for (let i = 1; i <= 3; i++) {
    f.app.db.exec('UPDATE x_media_uploads SET next_check=1');
    await Promise.all([f.app.runDue(), f.app.runDue()]);
    assert.equal(polls, i);
    assert.equal(tweets.length, i === 3 ? 2 : 1);
  }
  assert.equal(sessions.size, 3);
  assert.deepEqual(tweets[1], {
    text: '동영상',
    media: { media_ids: [third] },
    reply: { in_reply_to_tweet_id: '101' },
  });
  assert.equal(f.app.db.prepare('SELECT status FROM posts WHERE id=?').get(post.id).status, 'published');
  assert.deepEqual(
    f.app.db
      .prepare('SELECT external_id FROM thread_parts ORDER BY position')
      .all()
      .map((r) => r.external_id),
    ['101', '102'],
  );
  assert.equal(await f.app.runDue(), false);
});

test('a missing file, processing rejection or expired X upload ends before post creation', async (t) => {
  let tweets = 0,
    finals = 0,
    polls = 0;
  const id = '9999';
  const f = await fixture(t, async (raw) => {
    const u = new URL(raw);
    if (u.pathname.endsWith('/initialize')) return Response.json({ data: { id } });
    if (u.pathname.endsWith('/append')) return new Response(null, { status: 204 });
    if (u.pathname.endsWith('/finalize')) {
      finals++;
      return Response.json({
        data: { id, processing_info: { state: 'pending', check_after_secs: 30 } },
      });
    }
    if (u.pathname.endsWith('/upload')) {
      polls++;
      return Response.json({ data: { id, processing_info: { state: 'failed' } } });
    }
    tweets++;
    return Response.json({ data: { id: '0000' } });
  });
  f.grant();
  const file = await f.save(png, 'image/png');
  const media = [{ mediaId: file.id, type: 'image' }];
  async function attempt(simulate) {
    const row = f.post(media).data;
    await f.app.runDue();
    if (simulate) {
      simulate();
      await f.app.runDue();
    }
    assert.equal(f.app.db.prepare('SELECT status FROM posts WHERE id=?').get(row.id).status, 'failed');
    return f.app.db.prepare('SELECT * FROM deliveries WHERE post_id=?').get(row.id);
  }
  assert.match(
    (await attempt(() => f.app.db.exec('UPDATE x_media_uploads SET next_check=1'))).message,
    /처리를 거절/,
  );
  assert.match(
    (await attempt(() => f.app.db.exec('UPDATE x_media_uploads SET expires=1,next_check=1'))).message,
    /만료/,
  );
  await writeFile(join(f.ctx().dataDir, 'media', file.id), Buffer.alloc(png.length));
  assert.match((await attempt()).message, /형식이 일치/);
  await rm(join(f.ctx().dataDir, 'media', file.id));
  assert.match((await attempt()).message, /읽거나 전송/);
  assert.equal(finals, 2);
  assert.equal(polls, 1);
  assert.equal(tweets, 0);
});

test('disconnecting an account during a private upload stops its Post; a lost Post response stays unknown', async (t) => {
  let disconnect = true,
    publications = 0,
    init = 0;
  const f = await fixture(t, async (raw) => {
    const path = new URL(raw).pathname,
      id = '5421';
    if (path.endsWith('/initialize')) {
      init++;
      return Response.json({ data: { id } });
    }
    if (path.endsWith('/append')) {
      if (disconnect) f.app.db.exec("DELETE FROM social_accounts WHERE id='acct'");
      return new Response(null, { status: 204 });
    }
    if (path.endsWith('/finalize')) return Response.json({ data: { id } });
    publications++;
    throw new Error('network lost after public Post acceptance');
  });
  f.grant();
  const account = f.app.db.prepare("SELECT * FROM social_accounts WHERE id='acct'").get();
  const media = [{ mediaId: (await f.save(png, 'image/png')).id, type: 'image' }];
  const p1 = f.post(media).data;
  await f.app.runDue();
  assert.equal(
    f.app.db.prepare('SELECT status FROM deliveries WHERE post_id=?').get(p1.id).status,
    'failed',
  );
  assert.equal(publications, 0);
  disconnect = false;
  f.app.db
    .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
    .run(
      account.id,
      account.workspace_id,
      account.channel,
      account.external_id,
      account.name,
      account.credentials,
    );
  f.grant();
  const p2 = f.post(media).data;
  await f.app.runDue();
  assert.equal(
    f.app.db.prepare('SELECT status FROM deliveries WHERE post_id=?').get(p2.id).status,
    'unknown',
  );
  f.restart();
  assert.equal(await f.app.runDue(), false);
  assert.equal(publications, 1);
  assert.equal(init, 2);
});

test('an OAuth refresh failure during private media preparation is recorded as unposted', async (t) => {
  let requests = 0;
  const f = await fixture(t, async (raw) => {
    requests++;
    assert.equal(new URL(raw).pathname, '/2/oauth2/token');
    return new Response(null, { status: 401 });
  });
  f.grant();
  f.app.db
    .prepare("UPDATE social_accounts SET credentials=? WHERE id='acct'")
    .run(seal({ access: 'expired', expires: 1, refresh: 'old-refresh' }, f.ctx().key));
  const file = await f.save(png, 'image/png');
  const post = f.post([{ mediaId: file.id, type: 'image' }]).data;
  await f.app.runDue();
  assert.equal(
    f.app.db.prepare('SELECT status FROM deliveries WHERE post_id=?').get(post.id).status,
    'failed',
  );
  assert.equal(requests, 1);
});

test('a pre-media database with an in-flight OAuth state migrates without granting a new permission', async (t) => {
  const f = await fixture(t, async () => Response.json({ data: { id: '73' } }));
  const db = f.app.db;
  const legacy = db.prepare("SELECT credentials FROM social_accounts WHERE id='acct'").get().credentials;
  db.exec(`DROP TABLE x_media_uploads; DROP TABLE x_media_grants;
    ALTER TABLE oauth_requests DROP COLUMN x_media_requested;
    INSERT INTO oauth_requests(hash,workspace_id,session,channel,verifier,expires) VALUES('old','ws','a','x','v',100)`);
  initSocial(db);
  initSocial(db);
  assert.equal(
    db.prepare("SELECT x_media_requested FROM oauth_requests WHERE hash='old'").get().x_media_requested,
    0,
  );
  assert.equal(
    db.prepare("SELECT credentials FROM social_accounts WHERE id='acct'").get().credentials,
    legacy,
  );
  assert.equal(db.prepare('SELECT 1 FROM x_media_grants').get(), undefined);
  assert.equal(f.post([], {}, { text: '기존 계정 글' }).status, 201);
  await f.app.runDue();
  assert.equal(db.prepare('SELECT status FROM deliveries').get().status, 'sent');
});
