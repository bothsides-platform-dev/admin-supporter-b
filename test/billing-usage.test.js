import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.js';

test('managed organizations share storage and monthly external request capacity across workspaces, REST and MCP', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'billing-usage-'));
  const app = createApp({
    dataDir: dir,
    env: { BILLING_MODE: 'managed' },
    origin: 'http://127.0.0.1:0',
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const post = (path, body, headers = {}) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const account = await post('/api/register', {
    name: '요금',
    email: 'limits@example.test',
    password: 'limits-example-test',
  });
  const cookie = account.headers.get('set-cookie').split(';')[0];
  const ws = app.db.prepare('SELECT id FROM workspaces').get().id;
  const session = { cookie, 'X-Workspace-Id': ws };
  assert.equal((await post('/api/billing/trial', { plan: 'pro' }, session)).status, 200);
  const other = (await (await post('/api/workspaces', { name: '자료실' }, session)).json()).id;
  const key = (await (await post('/api/keys', { name: 'sdk' }, session)).json()).token;
  const api = { Authorization: 'Bearer ' + key };
  const state = async () =>
    (await (await fetch(origin + '/api/billing', { headers: session })).json()).resourceUsage;
  assert.equal((await state()).bytes, 0);
  const sources = Array.from({ length: 99 }, (_, i) => ({ url: 'https://example.test/feed/' + i }));
  assert.equal(
    (await post('/api/feeds', { feeds: sources }, { ...session, 'X-Workspace-Id': other })).status,
    201,
  );
  assert.equal(
    (
      await post(
        '/api/feeds',
        { feeds: [{ url: 'https://new.test/one' }, { url: 'https://new.test/two' }] },
        session,
      )
    ).status,
    409,
  );
  assert.equal((await state()).sources, 99);
  assert.equal((await post('/api/feeds', { url: 'https://new.test/one' }, session)).status, 201);
  assert.equal((await state()).sources, 100);

  // One row represents previously stored bytes. The upload at the boundary uses real file I/O.
  app.db
    .prepare(
      "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES('existing',?,'original','video/mp4',?,'now')",
    )
    .run(other, 100e9 - 2);
  const put = (bytes) =>
    fetch(origin + '/api/media', {
      method: 'POST',
      headers: { ...session, 'Content-Type': 'text/plain', 'X-File-Name': 'clip.txt' },
      body: Buffer.alloc(bytes, 65),
    });
  const accepted = await put(2);
  assert.equal(accepted.status, 201);
  assert.equal((await put(1)).status, 409);
  assert.equal((await readdir(join(dir, 'media'))).length, 1);
  assert.equal((await state()).bytes, 100e9);
  assert.equal((await state()).calls, 0);
  const client = new Client({ name: 'quota-test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + '/mcp'), { requestInit: { headers: api } }),
  );
  try {
    await client.listTools();
    assert.equal((await state()).calls, 0);
    const result = await client.callTool({ name: 'list_accounts', arguments: {} });
    assert.ok(!result.isError);
    assert.equal((await state()).calls, 1);
    app.db.prepare('UPDATE billing_api_usage SET calls=49999').run();
    const both = await Promise.all([
      fetch(origin + '/api/posts', { headers: api }),
      fetch(origin + '/api/accounts', { headers: api }),
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 429]);
    assert.equal((await client.callTool({ name: 'list_posts', arguments: {} })).isError, true);
    assert.equal((await state()).calls, 50000);
    assert.equal((await fetch(origin + '/api/posts', { headers: session })).status, 200);
  } finally {
    await client.close();
  }
});
