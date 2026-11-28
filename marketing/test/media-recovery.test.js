import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server/app.js';
import { storeMedia, libraryRoute } from '../server/library.js';
import { issueMediaUrl } from '../server/publish-media.js';
import { seal, accessToken } from '../server/social.js';

async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'publish-media-test'));
  const app = createApp({ dataDir, env: {}, origin: 'http://127.0.0.1:0' });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const key = await readFile(join(dataDir, 'credential.key'));
  app.db.exec("INSERT INTO workspaces VALUES('workspace','공간')");
  t.after(async () => {
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dataDir, { force: true, recursive: true });
  });
  return { db: app.db, dataDir, key, origin, workspaceId: 'workspace', runDue: app.runDue };
}
test('only the issued media capability serves bytes and queued posts retain their media', async (t) => {
  const ctx = await setup(t);
  const item = await storeMedia(ctx, Readable.from([Buffer.from([1, 2, 3, 4])]), {
    name: 'file.png',
    mime: 'image/png',
  });
  const url = new URL(issueMediaUrl(ctx, { id: item.id, workspace_id: ctx.workspaceId }));
  const response = await fetch(url, { headers: { Range: 'bytes=1-2' } });
  assert.equal(response.status, 206);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [2, 3]);
  url.searchParams.set('w', 'other');
  assert.equal((await fetch(url)).status, 404);
  ctx.db
    .prepare(
      'INSERT INTO posts(id,workspace_id,title,text,targets,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(
      'post',
      ctx.workspaceId,
      '제목',
      '',
      JSON.stringify([{ channel: 'instagram', media: [{ mediaId: item.id, type: 'image' }] }]),
      'pending_approval',
      'now',
      'now',
    );
  const del = { ...ctx, pathname: '/api/media/' + item.id, method: 'DELETE', body: {}, send() {} };
  await assert.rejects(libraryRoute(del), { status: 409 });
  ctx.db.exec("UPDATE posts SET status='draft'");
  await libraryRoute(del);
  assert.equal(ctx.db.prepare('SELECT count(*) AS n FROM media').get().n, 0);
});

test('two independent callers share one refresh of a rotating access token', async (t) => {
  const ctx = await setup(t);
  const credentials = seal({ access: 'expired', refresh: 'one-use', expires: Date.now() - 1 }, ctx.key);
  ctx.db
    .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
    .run('a', 'workspace', 'x', 'external', '계정', credentials);
  let calls = 0;
  ctx.env = { X_CLIENT_ID: 'client', X_CLIENT_SECRET: 'secret' };
  ctx.request = async () => {
    calls++;
    await delay(20);
    return Response.json({ access_token: 'current', refresh_token: 'rotated', expires_in: 3600 });
  };
  const account = ctx.db.prepare('SELECT * FROM social_accounts').get();
  assert.deepEqual(await Promise.all([accessToken(ctx, account), accessToken(ctx, account)]), [
    'current',
    'current',
  ]);
  assert.equal(calls, 1);
});

test('recovery keeps other interrupted posts locked and honours existing provider receipts', async (t) => {
  const ctx = await setup(t);
  const old = new Date(Date.now() - 3600000).toISOString();
  for (const id of ['one', 'two']) {
    ctx.db
      .prepare(
        'INSERT INTO posts(id,workspace_id,title,text,targets,status,scheduled_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        'workspace',
        '제목',
        '원본',
        JSON.stringify([{ channel: 'x', accountId: 'account' }]),
        'publishing',
        old,
        old,
        old,
      );
    ctx.db.prepare("INSERT INTO deliveries VALUES(?,?,'sent','receipt',NULL,?)").run(id, 'account', 0);
  }
  assert.equal(await ctx.runDue(), true);
  const states = ctx.db
    .prepare('SELECT status FROM posts ORDER BY status')
    .all()
    .map((p) => p.status);
  assert.deepEqual(states, ['published', 'publishing']);
  assert.equal(await ctx.runDue(), true);
  assert.equal(ctx.db.prepare("SELECT count(*) AS n FROM posts WHERE status='published'").get().n, 2);
});
