import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { initAccess } from '../server/access.js';
import { createMcpHttp } from '../server/mcp-http.js';
import { digest, opaque } from '../server/common.js';
import { createApp } from '../server/app.js';

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  initAccess(db);
  db.exec(`INSERT INTO users VALUES('user','user@example.org','회원','unused');
    INSERT INTO workspaces VALUES('one','첫 번째'),('two','두 번째');
    INSERT INTO members VALUES('one','user','owner')`);
  const session = opaque(),
    key = 'mw_' + opaque();
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(session), 'user', Date.now() + 600000);
  db.prepare('INSERT INTO api_keys VALUES(?,?,?,?)').run('key', 'one', 'test', digest(key));
  const base = { db, key: randomBytes(32), env: { MCP_ALLOWED_ORIGINS: 'https://approved.example' } },
    calls = [];
  const handler = createMcpHttp(base, async (identity, path, method, body) => {
    calls.push({ identity, path, method, body });
    return { workspace: identity.workspaceId, ok: true };
  });
  const server = createServer((req, res) => {
    if (!handler(req, res, new URL(req.url, base.origin).pathname)) {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = (base.origin = 'http://127.0.0.1:' + server.address().port);
  const resource = origin + '/mcp';
  t.after(async () => {
    await new Promise((done) => server.close(done));
    db.close();
  });
  const request = (path, options) => fetch(new URL(path, origin), { redirect: 'manual', ...options });
  const post = (path, data, headers) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
  const form = (path, data) => request(path, { method: 'POST', body: new URLSearchParams(data) });
  const callback = 'http://127.0.0.1:4041/return';
  async function register(fields = {}) {
    return post('/register', {
      client_name: '로컬 MCP',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      ...fields,
    });
  }
  async function authorize(client, changes = {}) {
    const verifier = opaque();
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: callback,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      scope: 'workspace.read workspace.write',
      resource,
      state: 'roundtrip',
      ...changes,
    });
    const response = await request('/authorize?' + query);
    const consent = response.headers.get('location');
    const proof = response.headers.get('set-cookie')?.split(';')[0];
    const cookie = 'session=' + session + '; ' + proof;
    return { consent, cookie, verifier, query, response };
  }
  async function approve(auth, fields = {}, headers = {}) {
    return post(
      auth.consent,
      {
        decision: 'approve',
        workspaceId: 'one',
        scopes: ['workspace.read', 'workspace.write'],
        ...fields,
      },
      { cookie: auth.cookie, origin, ...headers },
    );
  }
  async function tokenGrant(client, fields = {}) {
    const auth = await authorize(client);
    const redirect = new URL((await (await approve(auth, fields)).json()).redirect);
    assert.equal(redirect.searchParams.get('state'), 'roundtrip');
    const request = {
      client_id: client.client_id,
      grant_type: 'authorization_code',
      redirect_uri: callback,
      code: redirect.searchParams.get('code'),
      code_verifier: auth.verifier,
      resource,
    };
    if (client.client_secret) request.client_secret = client.client_secret;
    const response = await form('/token', request);
    assert.equal(response.status, 200);
    return { tokens: await response.json(), request };
  }
  async function sdk(token) {
    const client = new Client({ name: 'fixture', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers: { Authorization: 'Bearer ' + token, 'X-Workspace-Id': 'two' } },
      }),
    );
    t.after(() => client.close());
    return client;
  }
  return {
    db,
    resource,
    origin,
    session,
    key,
    calls,
    register,
    request,
    form,
    post,
    authorize,
    approve,
    callback,
    tokenGrant,
    sdk,
  };
}

test('protected metadata, dynamic registration and workspace API key work with an HTTP MCP SDK client', async (t) => {
  const f = await setup(t);
  const unauthorized = await f.request('/mcp');
  assert.equal(unauthorized.status, 401);
  const resourceMetadata = unauthorized.headers
    .get('www-authenticate')
    .match(/resource_metadata="([^"]+)"/)[1];
  const prm = await (await fetch(resourceMetadata)).json();
  assert.equal(prm.resource, f.resource);
  const as = await (await f.request('/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.ok(as.registration_endpoint && as.revocation_endpoint);
  const preflight = await f.request('/mcp', {
    method: 'OPTIONS',
    headers: { origin: 'https://approved.example' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://approved.example');
  assert.equal(
    (await f.request('/mcp', { method: 'OPTIONS', headers: { origin: 'https://other.example' } }))
      .status,
    403,
  );
  assert.equal((await f.register({ redirect_uris: ['http://public.example/cb'] })).status, 400);
  const registration = await f.register({ token_endpoint_auth_method: 'client_secret_post' });
  assert.equal(registration.status, 201);
  const clientInfo = await registration.json();
  assert.ok(clientInfo.client_secret);
  assert.ok(
    !f.db.prepare('SELECT config FROM mcp_clients').get().config.includes(clientInfo.client_secret),
  );
  const client = await f.sdk(f.key);
  assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'create_draft'));
  const result = await client.callTool({ name: 'create_draft', arguments: { text: '초안' } });
  assert.deepEqual(JSON.parse(result.content[0].text), { workspace: 'one', ok: true });
  assert.equal(f.calls[0].identity.keyId, 'key');
  assert.equal(f.calls[0].body.status, 'draft');
  f.db.exec('DELETE FROM api_keys');
  assert.equal((await f.request('/mcp', { headers: { authorization: 'Bearer ' + f.key } })).status, 401);
});

test('authorization requires browser consent, workspace membership, registered redirect, scope, resource and S256', async (t) => {
  const f = await setup(t);
  const client = await (await f.register()).json();
  const wrongRedirect = await f.authorize(client, { redirect_uri: 'https://other.example/return' });
  assert.equal(wrongRedirect.response.status, 400);
  assert.equal(wrongRedirect.consent, null);
  const wrongTarget = await f.authorize(client, { resource: 'https://other.example/mcp' });
  assert.equal(new URL(wrongTarget.consent).searchParams.get('error'), 'invalid_target');
  assert.equal(
    new URL((await f.authorize(client, { scope: 'other' })).consent).searchParams.get('error'),
    'invalid_scope',
  );
  const auth = await f.authorize(client);
  assert.equal(auth.response.status, 302);
  assert.equal((await f.request(auth.consent + '/info')).status, 400);
  const info = await (
    await f.request(auth.consent + '/info', { headers: { cookie: auth.cookie } })
  ).json();
  assert.deepEqual(
    info.workspaces.map((w) => w.id),
    ['one'],
  );
  const html = await f.request(auth.consent, { headers: { cookie: auth.cookie } });
  assert.equal(html.status, 200);
  assert.match(await html.text(), /연결 승인/);
  assert.equal((await f.approve(auth, {}, { origin: 'https://other.example' })).status, 403);
  assert.equal((await f.approve(auth, { workspaceId: 'two' })).status, 403);
  assert.equal((await f.approve(auth, { scopes: ['other'] })).status, 400);
  const redirect = new URL(
    (await (await f.approve(auth, { scopes: ['workspace.read'] })).json()).redirect,
  );
  const exchange = {
    client_id: client.client_id,
    grant_type: 'authorization_code',
    redirect_uri: f.callback,
    resource: f.resource,
    code_verifier: auth.verifier,
    code: redirect.searchParams.get('code'),
  };
  assert.equal((await f.approve(auth)).status, 400);
  for (const invalid of [
    { code_verifier: opaque() },
    { redirect_uri: 'http://127.0.0.1:12345/return' },
    { resource: 'https://other.example/mcp' },
  ])
    assert.equal((await f.form('/token', { ...exchange, ...invalid })).status, 400);
  const tokens = await (await f.form('/token', exchange)).json();
  assert.equal(tokens.scope, 'workspace.read');
  assert.equal((await f.form('/token', exchange)).status, 400);
  const sdk = await f.sdk(tokens.access_token);
  assert.equal(
    JSON.parse((await sdk.callTool({ name: 'list_posts', arguments: {} })).content[0].text).workspace,
    'one',
  );
  assert.equal(
    (await sdk.callTool({ name: 'create_draft', arguments: { text: '초안' } })).isError,
    true,
  );
  assert.equal(f.calls.length, 1);
  f.db.exec("DELETE FROM members WHERE user_id='user'");
  assert.equal(
    (await f.request('/mcp', { headers: { authorization: 'Bearer ' + tokens.access_token } })).status,
    401,
  );
  const deny = await f.authorize(client);
  const denied = new URL((await (await f.approve(deny, { decision: 'deny' })).json()).redirect);
  assert.equal(denied.searchParams.get('error'), 'access_denied');
  assert.equal(denied.searchParams.get('code'), null);
});

test('refresh rotation is single-use, scopes only narrow and revocation invalidates the grant', async (t) => {
  const f = await setup(t);
  const client = await (await f.register({ token_endpoint_auth_method: 'client_secret_post' })).json();
  const { tokens } = await f.tokenGrant(client);
  const refresh = {
    client_id: client.client_id,
    client_secret: client.client_secret,
    grant_type: 'refresh_token',
    resource: f.resource,
    refresh_token: tokens.refresh_token,
    scope: 'workspace.read',
  };
  assert.equal((await f.form('/token', { ...refresh, client_secret: 'invalid' })).status, 400);
  const rotated = await (await f.form('/token', refresh)).json();
  assert.ok(rotated.refresh_token && rotated.refresh_token !== tokens.refresh_token);
  assert.equal(rotated.scope, 'workspace.read');
  assert.equal(
    (
      await f.form('/token', {
        ...refresh,
        refresh_token: rotated.refresh_token,
        scope: 'workspace.write',
      })
    ).status,
    400,
  );
  assert.equal((await f.form('/token', refresh)).status, 400);
  assert.equal(
    (await f.request('/mcp', { headers: { authorization: 'Bearer ' + rotated.access_token } })).status,
    401,
  );
  const fresh = await f.tokenGrant(client);
  const headers = { cookie: 'session=' + f.session, origin: f.origin };
  const grants = await (await f.request('/mcp/connections', { headers })).json();
  assert.equal(grants.length, 1);
  assert.equal(grants[0].workspace, '첫 번째');
  assert.equal(
    (
      await f.form('/revoke', {
        client_id: client.client_id,
        client_secret: client.client_secret,
        token: fresh.tokens.refresh_token,
      })
    ).status,
    200,
  );
  assert.equal(
    (await f.request('/mcp', { headers: { authorization: 'Bearer ' + fresh.tokens.access_token } }))
      .status,
    401,
  );
  const other = await f.tokenGrant(client);
  const [grant] = await (await f.request('/mcp/connections', { headers })).json();
  assert.equal(
    (await f.request('/mcp/connections/' + grant.id, { method: 'DELETE', headers })).status,
    200,
  );
  assert.equal(
    (await f.request('/mcp', { headers: { authorization: 'Bearer ' + other.tokens.access_token } }))
      .status,
    401,
  );
});

test('official SDK discovers OAuth, obtains consent and creates a persistent draft through the integrated workspace app', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workspace-mcp-'));
  const app = createApp({ dataDir, origin: 'http://127.0.0.1:0', env: {} });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dataDir, { force: true, recursive: true });
  });
  const signup = await fetch(origin + '/api/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'MCP 검증',
      email: 'mcp@example.test',
      password: 'local fixture user password',
    }),
  });
  assert.equal(signup.status, 200);
  const session = signup.headers.get('set-cookie').split(';')[0];
  const workspace = (
    await (await fetch(origin + '/api/session', { headers: { cookie: session } })).json()
  ).workspaces[0].id;
  const provider = {
    redirectUrl: 'http://127.0.0.1:4225/client-return',
    get clientMetadata() {
      return {
        redirect_uris: [this.redirectUrl],
        client_name: 'SDK 도구',
        scope: 'workspace.read workspace.write',
        token_endpoint_auth_method: 'none',
      };
    },
    state: () => 'test-state',
    clientInformation() {
      return this.client;
    },
    saveClientInformation(c) {
      this.client = c;
    },
    tokens() {
      return this.saved;
    },
    saveTokens(token) {
      this.saved = token;
    },
    codeVerifier() {
      return this.verifier;
    },
    saveCodeVerifier(v) {
      this.verifier = v;
    },
    redirectToAuthorization(u) {
      this.authorizationUrl = u;
    },
  };
  const serverUrl = new URL(origin + '/mcp');
  assert.equal(await auth(provider, { serverUrl }), 'REDIRECT');
  const authorization = await fetch(provider.authorizationUrl, { redirect: 'manual' });
  const consent = new URL(authorization.headers.get('location'), origin);
  const cookie = session + '; ' + authorization.headers.get('set-cookie').split(';')[0];
  const grant = await fetch(consent, {
    method: 'POST',
    headers: { cookie, origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      decision: 'approve',
      workspaceId: workspace,
      scopes: ['workspace.read', 'workspace.write'],
    }),
  });
  const callback = new URL((await grant.json()).redirect);
  assert.equal(callback.searchParams.get('state'), 'test-state');
  assert.equal(
    await auth(provider, { serverUrl, authorizationCode: callback.searchParams.get('code') }),
    'AUTHORIZED',
  );
  const sdk = new Client({ name: 'integration', version: '1' });
  await sdk.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }));
  try {
    const stored = await sdk.callTool({ name: 'create_draft', arguments: { text: 'MCP 통합 초안' } });
    assert.ok(!stored.isError, stored.content[0].text);
    const post = JSON.parse(stored.content[0].text);
    const result = await sdk.callTool({ name: 'list_posts', arguments: {} });
    const list = JSON.parse(result.content[0].text);
    assert.ok(list.some((p) => p.id === post.id && p.status === 'draft'));
    const restList = await (
      await fetch(origin + '/api/posts', { headers: { cookie: session, 'X-Workspace-Id': workspace } })
    ).json();
    assert.ok(restList.some((p) => p.id === post.id));
  } finally {
    await sdk.close();
  }
});
