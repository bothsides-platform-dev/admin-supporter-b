import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountMarketing } from '../server/embedded.js';

test('관리자 인증과 권한 회수가 공유 마케팅 워크스페이스의 각 요청에 적용된다', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onair-admin-'));
  let denied = false;
  let unavailable = false;
  let menuDown = false;
  const font = join(dir, 'console.woff2');
  await writeFile(font, 'font-fixture');
  const server = createServer();
  const app = mountMarketing({
    shell: {
      tokens: ':root { --md-sys-color-primary: #0061a4; }', font,
      async load(cookie) {
        assert.doesNotMatch(cookie, /unrelated|(^|; )session=/);
        if (menuDown) return Response.redirect('http://localhost/login', 307);
        return Response.json({ role: '운영자', account: 'first@example.test', secret: 'drop', groups: [
          { id: 'queues', collapsedByDefault: true, label: '처리 대기', items: [
            { href: '/review', label: '입점 심사', count: 4, permission: 'data.view' },
            { href: 'https://other.example/phish', label: '외부' }, { href: '//other.example', label: '외부' },
            { href: '/marketing/', label: '마케팅툴', count: -1 },
          ] },
          { id: 'Not A Key', collapsedByDefault: 'yes', label: '홈', items: [{ href: '/', label: '대시보드' }] },
        ], accountItems: [
          { href: '/passkeys', label: '내 패스키', permission: 'data.view', count: 9 }, { href: '//other.example', label: '외부' },
        ] });
      },
    },
    server, dataDir: dir, origin: 'http://127.0.0.1:0',
    env: { X_CLIENT_ID: 'test', X_CLIENT_SECRET: 'test' },
    async verifyAdmin(cookie) {
      assert.doesNotMatch(cookie, /unrelated|(^|; )session=/);
      if (unavailable) throw new Error('검증 실패');
      if (!cookie.includes('admin-mfa=')) return Response.redirect('http://localhost/login/2fa', 307);
      if (denied) return Response.redirect('http://localhost/login?error=AccessDenied', 307);
      const second = cookie.includes('admin-mfa=second');
      return Response.json({
        id: second ? '00000000-0000-4000-a000-000000000002' : '00000000-0000-4000-a000-000000000001',
        email: second ? 'second@example.test' : 'first@example.test',
        binding: (second ? 'b' : 'a').repeat(64),
      });
    },
  });
  server.on('request', app.handleRequest).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    await Promise.all([new Promise(done => server.close(done)), app.stopJobs()]);
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const get = (path, headers = {}) => fetch(origin + path, { headers, redirect: 'manual' });
  const post = (path, body, headers = {}) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin, ...headers }, body: JSON.stringify(body),
  });
  const first = { cookie: '__Secure-admin-authjs.session-token.0=fixture; __Host-admin-mfa=first; unrelated=drop' };
  const second = { cookie: 'admin-authjs.session-token=fixture; admin-mfa=second' };
  assert.equal((await get('/api/session')).status, 404);
  assert.equal((await get('/marketing?from=admin')).headers.get('location'), '/marketing/?from=admin');
  const entry = await get('/marketing/?from=admin');
  const login = new URL(entry.headers.get('location'), origin);
  assert.equal(login.pathname, '/login');
  assert.equal(login.searchParams.get('callbackUrl'), '/marketing/?from=admin');
  const mfa = await get('/marketing/', { cookie: 'admin-authjs.session-token=fixture' });
  assert.equal(new URL(mfa.headers.get('location'), origin).pathname, '/login/2fa');
  assert.equal((await get('/marketing/api/session', { cookie: 'session=standalone' })).status, 401);
  assert.equal((await post('/marketing/api/register', {}, first)).status, 403);
  const sessionResponse = await get('/marketing/api/session', first);
  assert.equal(sessionResponse.headers.get('set-cookie'), null);
  const a = await sessionResponse.json();
  const b = await (await get('/marketing/api/session', second)).json();
  assert.equal(a.adminConsole, true);
  const page = await (await get('/marketing/', first)).text();
  assert.match(page, /<html lang="ko" data-console>/);
  assert.match(page, /<title>마케팅툴 · 서포트비 어드민<\/title>/);
  assert.ok(page.indexOf('./admin-shell.css') > page.indexOf('./inbox.css'));
  assert.match(page, /<script src="\.\/admin-theme\.js"><\/script>/);
  assert.match(await (await get('/marketing/admin-tokens.css')).text(), /--md-sys-color-primary/);
  const typeface = await get('/marketing/admin-font.woff2');
  assert.equal(typeface.headers.get('content-type'), 'font/woff2');
  assert.equal(await typeface.text(), 'font-fixture');
  assert.deepEqual(await (await get('/marketing/api/admin-shell', first)).json(), {
    role: '운영자', account: 'first@example.test', groups: [
      { id: 'queues', collapsedByDefault: true, label: '처리 대기', items: [
        { href: '/review', label: '입점 심사', count: 4 }, { href: '/marketing/', label: '마케팅툴', count: 0 },
      ] },
      // A malformed key is dropped along with its default, so that group simply stays open.
      { label: '홈', items: [{ href: '/', label: '대시보드', count: 0 }] },
    ],
    accountItems: [{ href: '/passkeys', label: '내 패스키' }],
  });
  assert.equal((await get('/marketing/api/admin-shell')).status, 401);
  menuDown = true;
  assert.equal((await get('/marketing/api/admin-shell', first)).status, 503);
  assert.notEqual(a.user.id, b.user.id);
  assert.equal(a.workspaces[0].id, b.workspaces[0].id);
  assert.equal(a.workspaces[0].role, 'owner');
  assert.equal(b.workspaces[0].role, 'admin');
  const idea = { title: '공유 기획안', source: '마케팅 회의' };
  assert.equal((await post('/marketing/api/ideas', idea, { ...first, origin: 'https://other.test' })).status, 403);
  assert.equal((await post('/marketing/api/ideas', idea, first)).status, 201);
  assert.equal((await (await get('/marketing/api/ideas', second)).json())[0].title, '공유 기획안');
  assert.equal((await get('/marketing/api/ideas', { ...second, 'X-Workspace-Id': 'another' })).status, 403);
  const upload = await fetch(origin + '/marketing/api/media', {
    method: 'POST', headers: { ...first, origin, 'X-File-Name': 'brief.txt', 'Content-Type': 'text/plain' },
    body: 'shared campaign brief',
  });
  assert.equal(upload.status, 201);
  const preview = await get('/marketing/api/media/' + (await upload.json()).id + '/preview', second);
  assert.equal(preview.status, 307);
  const file = preview.headers.get('location');
  assert.ok(file.startsWith('/marketing/api/media/'));
  assert.equal(await (await get(file, second)).text(), 'shared campaign brief');
  const oauth = await (await post('/marketing/api/accounts/x/connect', {}, first)).json();
  assert.equal(new URL(oauth.url).searchParams.get('redirect_uri'), origin + '/marketing/oauth/x/callback');
  const prm = await (await get('/.well-known/oauth-protected-resource/marketing/mcp')).json();
  assert.equal(prm.resource, origin + '/marketing/mcp');
  assert.deepEqual(prm.authorization_servers, [origin + '/marketing']);
  const metadata = await (await get('/.well-known/oauth-authorization-server/marketing')).json();
  assert.equal(metadata.authorization_endpoint, origin + '/marketing/authorize');
  assert.equal(metadata.token_endpoint, origin + '/marketing/token');
  const challenge = await get('/marketing/mcp');
  assert.equal(challenge.status, 401);
  assert.ok(challenge.headers.get('www-authenticate').includes('/.well-known/oauth-protected-resource/marketing/mcp'));
  const callback = 'https://client.example.test/callback';
  const client = await (await post('/marketing/register', {
    redirect_uris: [callback], token_endpoint_auth_method: 'none',
  })).json();
  const params = new URLSearchParams({
    client_id: client.client_id, redirect_uri: callback, response_type: 'code', scope: 'workspace.read',
    resource: prm.resource, code_challenge_method: 'S256', code_challenge: 'a'.repeat(43),
  });
  const authorize = await get('/marketing/authorize?' + params);
  const consent = authorize.headers.get('location');
  assert.ok(consent.startsWith('/marketing/mcp/consent/'));
  const proof = authorize.headers.get('set-cookie');
  assert.ok(proof.includes('Path=' + consent));
  const browser = { cookie: first.cookie + '; ' + proof.split(';')[0] };
  const info = await (await get(consent + '/info', browser)).json();
  assert.equal(info.user, a.user.email);
  const approval = await (await post(consent, { decision: 'approve', workspaceId: a.workspaces[0].id, scopes: ['workspace.read'] }, browser)).json();
  assert.ok(new URL(approval.redirect).searchParams.has('code'));
  denied = true;
  assert.equal((await get('/marketing/api/posts', first)).status, 403);
  assert.equal((await get('/marketing/mcp/connections', first)).status, 403);
  denied = false;
  unavailable = true;
  assert.equal((await get('/marketing/api/session', first)).status, 503);
});

test('관리자 서버가 열리면 방문자가 없어도 같은 프로세스에서 저장된 작업을 처리한다', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onair-admin-queue-'));
  const server = createServer();
  const app = mountMarketing({
    server, dataDir: dir, origin: 'http://localhost:0', verifyAdmin: () => assert.fail(),
    shell: { load: () => assert.fail(), tokens: '', font: join(dir, 'console.woff2') },
  });
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'));
  const file = join(dir, 'media', 'retired-fixture');
  t.after(async () => {
    await Promise.all([new Promise(done => server.close(done)), app.stopJobs()]);
    db.close();
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(file, 'fixture');
  db.prepare('INSERT INTO retired_media VALUES (?)').run('retired-fixture');
  t.mock.timers.enable({ apis: ['setInterval'] });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.mock.timers.tick(10_000);
  await app.stopJobs();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM retired_media').get().n, 0);
  await assert.rejects(access(file), { code: 'ENOENT' });
});
