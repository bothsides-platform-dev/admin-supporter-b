import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initAccess } from '../server/access.js';
import { initLibrary } from '../server/library.js';
import { initImports, handleImports, importCallback } from '../server/imports.js';
import { seal, unseal } from '../server/social.js';

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  initAccess(db);
  initLibrary(db);
  initImports(db);
  db.exec(`INSERT INTO users VALUES('person','a@example.org','A','unused'),('second','b@example.org','B','unused');
    INSERT INTO workspaces VALUES('w','Workspace'),('other','Other');
    INSERT INTO members VALUES('w','person','owner'),('other','person','member'),('w','second','member');
    INSERT INTO sessions VALUES('session','person',9223372036854775807),('s2','second',9223372036854775807)`);
  const key = randomBytes(32),
    dataDir = await mkdtemp(join(tmpdir(), 'imports-'));
  await mkdir(join(dataDir, 'media'));
  t.after(async () => {
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const ctx = {
    db,
    key,
    dataDir,
    origin: 'http://localhost',
    session: 'session',
    user: { id: 'person' },
    workspaceId: 'w',
    role: 'owner',
    env: {
      DRIVE_CLIENT_ID: 'drive-id',
      DRIVE_CLIENT_SECRET: 'drive-secret',
      FIGMA_CLIENT_ID: 'figma-id',
      FIGMA_CLIENT_SECRET: 'figma-secret',
      CANVA_CLIENT_ID: 'canva-id',
      CANVA_CLIENT_SECRET: 'canva-secret',
    },
  };
  const request = async (path, body = {}, extra = {}, method = 'POST') => {
    let result;
    try {
      const handled = await handleImports({
        ...ctx,
        ...extra,
        body,
        method,
        pathname: '/api/imports' + path,
        send: (status, data) => {
          result = { status, data };
        },
      });
      assert.ok(handled);
      return result;
    } catch (error) {
      if (!error.status) throw error;
      return { status: error.status, error: error.message };
    }
  };
  function connect(p, who = 'person', expired = false) {
    db.prepare('INSERT INTO import_connections VALUES(?,?,?,?)').run(
      who,
      p,
      who + p,
      seal(
        { access: 'token-' + p, refresh: 'refresh', until: Date.now() + (expired ? -1000 : 3600000) },
        key,
      ),
    );
  }
  return { ctx, request, connect };
}
const json = (data) => Response.json(data);

test('PKCE state binds provider, session and user; callback consumes it once and keeps secrets encrypted', async (t) => {
  const { ctx, request } = await setup(t);
  const auth = await request('/figma/connect');
  const url = new URL(auth.data.url),
    state = url.searchParams.get('state');
  assert.equal(url.origin, 'https://www.figma.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'file_content:read');
  const callbackCtx = {
    ...ctx,
    url: new URL('http://localhost/oauth/import/figma/callback?code=success&state=' + state),
    request: async (target, opts) => {
      assert.equal(String(target), 'https://api.figma.com/v1/oauth/token');
      assert.equal(
        opts.headers.Authorization,
        'Basic ' + Buffer.from('figma-id:figma-secret').toString('base64'),
      );
      const verifier = opts.body.get('code_verifier');
      assert.equal(
        createHash('sha256').update(verifier).digest('base64url'),
        url.searchParams.get('code_challenge'),
      );
      return json({ access_token: 'private-access', refresh_token: 'long-refresh', expires_in: 300 });
    },
    res: {
      writeHead(status, headers) {
        assert.equal(status, 303);
        assert.equal(headers.Location, '/#imports');
        return { end() {} };
      },
    },
  };
  await assert.rejects(
    () => importCallback({ ...callbackCtx, session: 's2' }, 'figma'),
    (e) => e.status === 403,
  );
  await importCallback(callbackCtx, 'figma');
  await assert.rejects(
    () => importCallback(callbackCtx, 'figma'),
    (e) => e.status === 403,
  );
  const row = ctx.db.prepare('SELECT credentials FROM import_connections').get();
  assert.ok(!row.credentials.includes('private-access'));
  assert.equal(unseal(row.credentials, ctx.key).refresh, 'long-refresh');
  assert.equal((await request('', {}, {}, 'GET')).data.find((p) => p.id === 'figma').connected, true);
  assert.equal((await request('', {}, { keyId: 'key' }, 'GET')).status, 403);
});

test('only checked Drive files are stored; retry skips saved files and tickets stay bound to the user and workspace', async (t) => {
  const { ctx, connect, request } = await setup(t);
  connect('drive');
  connect('drive', 'second');
  const downloads = [];
  let failDoc = true;
  ctx.request = async (raw, opts) => {
    const u = new URL(raw);
    assert.equal(opts.headers.Authorization, 'Bearer token-drive');
    if (u.pathname === '/drive/v3/files')
      return json({
        files: [
          { id: 'a', name: 'A.mp4', mimeType: 'video/mp4' },
          { id: 'b', name: 'B', mimeType: 'application/vnd.google-apps.document' },
          { id: 'c', name: 'C.png', mimeType: 'image/png' },
        ],
        nextPageToken: 'another',
      });
    downloads.push(u.pathname);
    if (u.pathname.endsWith('/b/export')) {
      assert.equal(u.searchParams.get('mimeType'), 'application/pdf');
      if (failDoc) return new Response('', { status: 403 });
      return new Response('doc');
    }
    assert.equal(u.searchParams.get('alt'), 'media');
    return new Response('video');
  };
  const list = (await request('/drive/list')).data;
  assert.equal(list.next, 'another');
  const body = {
    items: list.items.slice(0, 2).map((i) => i.ticket),
    folder: 'campaign',
    requestId: 'import-1',
  };
  assert.equal((await request('/drive/save', body, { workspaceId: 'other' })).status, 403);
  assert.equal(
    (await request('/drive/save', body, { user: { id: 'second' }, session: 's2' })).status,
    403,
  );
  const first = (await request('/drive/save', body)).data;
  assert.deepEqual(
    first.items.map((i) => i.status),
    ['saved', 'failed'],
  );
  failDoc = false;
  const retry = (await request('/drive/save', body)).data;
  assert.deepEqual(
    retry.items.map((i) => i.status),
    ['saved', 'saved'],
  );
  assert.equal(retry.items[1].files[0].name, 'B.pdf');
  assert.equal(
    (await readFile(join(ctx.dataDir, 'media', retry.items[0].files[0].id))).toString(),
    'video',
  );
  assert.equal(
    (await request('/drive/save', body)).data.items[0].files[0].id,
    retry.items[0].files[0].id,
  );
  assert.equal(downloads.filter((v) => v === '/drive/v3/files/a').length, 1);
  assert.equal(downloads.filter((v) => v.includes('/c')).length, 0);
  assert.equal(ctx.db.prepare("SELECT count(1) n FROM media WHERE folder='campaign'").get().n, 2);
  assert.equal(
    (await request('/drive/save', { ...body, items: list.items.slice(0, 1).map((i) => i.ticket) }))
      .status,
    409,
  );
});

test('Figma selects nested frames and requests PNG 2x; CDN downloads carry no OAuth headers', async (t) => {
  const { ctx, connect, request } = await setup(t);
  connect('figma', 'person', true);
  let refreshes = 0;
  ctx.request = async (raw, opts) => {
    const u = new URL(raw);
    if (u.pathname === '/v1/oauth/refresh') {
      assert.equal(opts.body.get('refresh_token'), 'refresh');
      refreshes++;
      return json({ access_token: 'new', expires_in: 3600 });
    }
    assert.equal(opts.headers.Authorization, 'Bearer new');
    if (u.pathname === '/v1/files/File123')
      return json({
        document: {
          type: 'DOCUMENT',
          children: [
            {
              type: 'CANVAS',
              children: [
                {
                  type: 'FRAME',
                  id: '1:1',
                  name: 'Cover',
                  children: [{ type: 'FRAME', id: '2:1', name: 'Card' }],
                },
              ],
            },
          ],
        },
      });
    assert.equal(u.pathname, '/v1/images/File123');
    assert.equal(u.searchParams.get('scale'), '2');
    assert.equal(u.searchParams.get('format'), 'png');
    assert.equal(u.searchParams.get('ids'), '2:1');
    return json({ images: { '2:1': 'https://cdn.example.io/card.png' } });
  };
  ctx.fetchPublic = async (...args) => {
    assert.deepEqual(args, ['https://cdn.example.io/card.png']);
    return Readable.from([Buffer.from('png bytes')]);
  };
  const result = await request('/figma/list', { query: 'https://www.figma.com/design/File123/Test' });
  assert.equal(result.data.items.length, 2);
  const saved = (await request('/figma/save', { requestId: 'f', items: [result.data.items[1].ticket] }))
    .data.items[0];
  assert.equal(saved.files[0].name, 'Card.png');
  assert.equal(saved.files[0].mime, 'image/png');
  assert.equal(refreshes, 1);
  assert.equal(
    (await request('/figma/list', { query: 'https://other.example/design/File123/Test' })).status,
    400,
  );
});

test('Canva resumes export by job id and retries an individual failed design page without recreating completed pages', async (t) => {
  const { ctx, connect, request } = await setup(t);
  connect('canva');
  let jobs = 0;
  let page2Fails = true;
  const fetches = [];
  ctx.request = async (raw, opts) => {
    const u = new URL(raw);
    if (u.pathname === '/rest/v1/designs')
      return json({ items: [{ id: 'D', title: 'Summer', page_count: 2 }] });
    if (u.pathname === '/rest/v1/exports') {
      jobs++;
      assert.equal(JSON.parse(opts.body).format.type, 'png');
      return json({ job: { id: 'J', status: 'in_progress' } });
    }
    assert.equal(u.pathname, '/rest/v1/exports/J');
    return json({
      job: { id: 'J', status: 'success', urls: ['https://img.test/1', 'https://img.test/2'] },
    });
  };
  ctx.fetchPublic = async (url) => {
    fetches.push(url);
    if (url.endsWith('/2') && page2Fails) throw Error('unavailable');
    return Readable.from([Buffer.from(url)]);
  };
  const item = (await request('/canva/list')).data.items[0];
  const body = { items: [item.ticket], requestId: 'c' };
  assert.equal((await request('/canva/save', body)).data.items[0].status, 'pending');
  const partial = (await request('/canva/save', body)).data.items[0];
  assert.equal(partial.status, 'failed');
  assert.equal(partial.files.length, 1);
  page2Fails = false;
  assert.equal((await request('/canva/save', body)).data.items[0].files.length, 2);
  assert.equal(jobs, 1);
  assert.equal(fetches.filter((url) => url.endsWith('/1')).length, 1);
  assert.equal(ctx.db.prepare('SELECT count(1) n FROM media').get().n, 2);
});

test('verified media uploads deduplicate concurrent retries only within the same workspace, name and content', async (t) => {
  const { ctx } = await setup(t);
  const { storeMedia } = await import('../server/library.js');
  const bytes = Buffer.from('png-image');
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  const write = (context, hash = contentHash) =>
    storeMedia(context, Readable.from([bytes]), {
      name: 'slide-01.png',
      mime: 'image/png',
      contentHash: hash,
    });
  const [a, b] = await Promise.all([write(ctx), write(ctx)]);
  assert.equal(a.id, b.id);
  const other = await write({ ...ctx, workspaceId: 'other' });
  assert.notEqual(other.id, a.id);
  await assert.rejects(() => write(ctx, '0'.repeat(64)), /해시가 일치/);
  assert.equal(ctx.db.prepare('SELECT count(1) n FROM media').get().n, 2);
});
