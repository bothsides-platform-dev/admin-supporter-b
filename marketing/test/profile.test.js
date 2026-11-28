import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'profile-fixture-'));
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const client = 'google-fixture',
    key = { ...publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256' };
  const claims = {
    sub: 'stable-user',
    email: 'writer@example.test',
    name: '편집자',
    email_verified: true,
  };
  let flow;
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { GOOGLE_LOGIN_CLIENT_ID: client, GOOGLE_LOGIN_CLIENT_SECRET: 'secret-fixture' },
    request: async (url, init) => {
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [key] });
      assert.equal(url, 'https://oauth2.googleapis.com/token');
      assert.equal(
        createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),
        flow.searchParams.get('code_challenge'),
      );
      const now = Math.floor(Date.now() / 1000);
      const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const unsigned =
        encode({ alg: 'RS256', kid: 'key-1' }) +
        '.' +
        encode({
          iss: 'https://accounts.google.com',
          aud: client,
          iat: now,
          exp: now + 1000,
          nonce: flow.searchParams.get('nonce'),
          ...claims,
        });
      return Response.json({
        id_token:
          unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url'),
      });
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((d) => app.server.close(d));
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = (path, method = 'GET', body, cookie = '') =>
    fetch(url + path, {
      method,
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  const cookie = (r) => r.headers.get('set-cookie')?.split(';')[0] || '';
  async function start(action = 'login', session = '', currentPassword = '') {
    const r = await call('/api/login/google', 'POST', { action, currentPassword }, session);
    assert.equal(r.status, 200);
    flow = new URL((await r.json()).url);
    assert.equal(flow.hostname, 'accounts.google.com');
    const path = '/oauth/login/google?code=fixture&state=' + flow.searchParams.get('state');
    return {
      path,
      callback: () => call(path, 'GET', null, [session, cookie(r)].filter(Boolean).join('; ')),
    };
  }
  return { app, dir, claims, call, cookie, start };
}

test('verified Google sign-in creates one identity and workspace, supports password addition, rotation, and name change', async (t) => {
  const { app, start, cookie, claims, call } = await setup(t);
  const flow = await start();
  assert.equal((await call(flow.path)).status, 403);
  const login = await flow.callback();
  assert.equal(login.status, 303);
  assert.equal((await flow.callback()).status, 403);
  const session = cookie(login);
  const p = await (await call('/api/profile', 'GET', null, session)).json();
  assert.equal(p.googleEmail, claims.email);
  assert.equal(p.hasPassword, false);
  assert.ok(p.joined > 0);
  assert.equal((await call('/api/profile', 'PATCH', { name: '새 이름' }, session)).status, 200);
  const added = await call(
    '/api/profile/password',
    'POST',
    { password: 'new-password-strong' },
    session,
  );
  assert.equal(added.status, 200);
  const rotated = cookie(added);
  assert.equal((await call('/api/profile', 'GET', null, session)).status, 401);
  assert.equal(
    (
      await call(
        '/api/profile/password',
        'POST',
        { currentPassword: 'wrong-password', password: 'another-password' },
        rotated,
      )
    ).status,
    403,
  );
  const emailLogin = await call('/api/login', 'POST', {
    email: claims.email,
    password: 'new-password-strong',
  });
  assert.equal(emailLogin.status, 200);
  const second = await (await start()).callback();
  assert.equal(second.status, 303);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM workspaces').get().n, 1);
  assert.equal((await (await call('/api/profile', 'GET', null, cookie(second))).json()).name, '새 이름');
});

test('Google linking needs the existing session and password. Wrong audience and an unverified email cannot start sessions', async (t) => {
  const { app, start, cookie, claims, call } = await setup(t);
  const password = 'password-existing';
  const signup = await call('/api/register', 'POST', { name: '기존', email: claims.email, password });
  const owner = cookie(signup);
  let flow = await start();
  assert.equal((await flow.callback()).status, 409);
  assert.equal(
    (await call('/api/login/google', 'POST', { action: 'link', currentPassword: 'invalid' }, owner))
      .status,
    403,
  );
  flow = await start('link', owner, password);
  assert.equal((await flow.callback()).status, 303);
  flow = await start();
  assert.equal((await flow.callback()).status, 303);
  assert.equal(app.db.prepare('SELECT count(*) n FROM users').get().n, 1);
  claims.aud = 'different-client';
  flow = await start();
  assert.equal((await flow.callback()).status, 401);
  delete claims.aud;
  claims.email_verified = false;
  flow = await start();
  assert.equal((await flow.callback()).status, 401);
});

test('removal preview, fresh confirmation, and physical cleanup apply only to a disposable solo workspace', async (t) => {
  const { app, dir, call, cookie } = await setup(t);
  const email = 'leaving@example.test',
    password = 'retire-test-pass';
  const registration = await call('/api/register', 'POST', { name: '테스트 사용자', email, password });
  const session = cookie(registration);
  const ws = (await (await call('/api/session', 'GET', null, session)).json()).workspaces[0].id;
  const other = await call('/api/register', 'POST', {
    name: '유지할 팀',
    email: 'remain@example.test',
    password,
  });
  const key = await (await call('/api/keys', 'POST', { name: '탈퇴할 키' }, session)).json();
  const plan = async () => await (await call('/api/profile/removal', 'GET', null, session)).json();
  const before = await plan();
  assert.equal(before.organizations[0].action, 'delete');
  const file = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/media', {
    method: 'POST',
    headers: {
      cookie: session,
      'Content-Type': 'application/pdf',
      'X-File-Name': 'a.pdf',
    },
    body: '%PDF-1.4\n%%EOF',
  });
  assert.equal(file.status, 201);
  const id = (await file.json()).id;
  const args = {
    email,
    currentPassword: password,
    reason: '기타',
    feedback: '테스트',
    version: before.version,
  };
  let r = await call('/api/profile/removal/confirm', 'POST', args, session);
  assert.equal(r.status, 409);
  args.version = (await plan()).version;
  assert.equal(
    (await call('/api/profile/removal/confirm', 'POST', { ...args, currentPassword: 'wrong' }, session))
      .status,
    403,
  );
  assert.equal((await call('/api/profile/removal/confirm', 'POST', args, session)).status, 200);
  assert.equal((await call('/api/profile', 'GET', null, session)).status, 401);
  assert.equal(app.db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(ws), undefined);
  assert.equal(app.db.prepare('SELECT 1 FROM api_keys WHERE id=?').get(key.id), undefined);
  assert.equal(app.db.prepare('SELECT id FROM retired_media WHERE id=?').get(id).id, id);
  assert.equal(await app.runRetiredMedia(), true);
  assert.equal(await app.runRetiredMedia(), false);
  await assert.rejects(stat(join(dir, 'media', id)), { code: 'ENOENT' });
  assert.equal((await call('/api/profile', 'GET', null, cookie(other))).status, 200);
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a departing owner must name a successor, the shared post and connection survive and personal access is revoked', async (t) => {
  const { app, call, cookie } = await setup(t);
  const email = 'owner@example.test',
    password = 'retire-test-pass';
  const owner = cookie(await call('/api/register', 'POST', { name: '소유자', email, password }));
  const successor = cookie(
    await call('/api/register', 'POST', { name: '후임', email: 'successor@example.test', password }),
  );
  const original = await (await call('/api/session', 'GET', null, owner)).json();
  const next = (await (await call('/api/session', 'GET', null, successor)).json()).user.id;
  const ws = original.workspaces[0].id;
  app.db.prepare("INSERT INTO members VALUES(?,?,'member')").run(ws, next);
  app.db.prepare("INSERT INTO social_accounts VALUES('s',?,'x','ext','채널','fixture')").run(ws);
  app.db.prepare('INSERT INTO social_connected_by VALUES(?,?)').run('s', original.user.id);
  const result = await (
    await call('/api/posts', 'POST', { text: '고객사 콘텐츠', status: 'draft', targets: [] }, owner)
  ).json();
  const plan = await (await call('/api/profile/removal', 'GET', null, owner)).json(),
    org = plan.organizations[0];
  assert.equal(org.action, 'transfer');
  assert.equal(org.successors[0].id, next);
  const args = {
    email,
    currentPassword: password,
    reason: '기타',
    feedback: '테스트',
    version: plan.version,
  };
  assert.equal((await call('/api/profile/removal/confirm', 'POST', args, owner)).status, 400);
  assert.equal(
    (
      await call(
        '/api/profile/removal/confirm',
        'POST',
        { ...args, successors: { [org.id]: next } },
        owner,
      )
    ).status,
    200,
  );
  assert.equal(app.db.prepare('SELECT owner FROM organizations WHERE id=?').get(org.id).owner, next);
  assert.equal(
    app.db.prepare('SELECT role FROM members WHERE user_id=? AND workspace_id=?').get(next, ws).role,
    'owner',
  );
  assert.equal(
    app.db.prepare("SELECT user_id FROM social_connected_by WHERE account='s'").get().user_id,
    next,
  );
  assert.equal(app.db.prepare('SELECT author_id FROM posts WHERE id=?').get(result.id).author_id, next);
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a former member can retire and their previous team keeps its OAuth connection', async (t) => {
  const { app, call, cookie } = await setup(t),
    password = 'retire-test-pass';
  const api = async (name, email) =>
    cookie(await call('/api/register', 'POST', { name, email, password }));
  const email = 'former@example.test',
    former = await api('이전 멤버', email),
    owner = await api('조직', 'another@example.test');
  const me = await (await call('/api/session', 'GET', null, former)).json(),
    org = await (await call('/api/session', 'GET', null, owner)).json();
  app.db
    .prepare("INSERT INTO social_accounts VALUES('previous',?,'instagram','ig','모집 계정','fixture')")
    .run(org.workspaces[0].id);
  app.db.prepare("INSERT INTO social_connected_by VALUES('previous',?)").run(me.user.id);
  const plan = await (await call('/api/profile/removal', 'GET', null, former)).json();
  assert.equal(plan.organizations.length, 1);
  const response = await call(
    '/api/profile/removal/confirm',
    'POST',
    { email, currentPassword: password, version: plan.version, reason: '기타', feedback: '테스트' },
    former,
  );
  assert.equal(response.status, 200);
  assert.equal(
    app.db.prepare("SELECT user_id FROM social_connected_by WHERE account='previous'").get().user_id,
    org.user.id,
  );
});

test('a verified new Google account receives the 60-day referral and later sign-ins keep the same sponsor', async (t) => {
  const { app, start, call, cookie } = await setup(t);
  const reg = await call('/api/register', 'POST', {
    email: 'sponsor@example.test',
    password: 'good password here',
    name: '소개자',
  });
  const sponsor = cookie(reg),
    terms = (await (await call('/api/affiliate', 'GET', null, sponsor)).json()).terms;
  assert.equal(
    (await call('/api/affiliate/join', 'POST', { code: 'Google24', terms, accepted: true }, sponsor))
      .status,
    200,
  );
  const visit = cookie(await call('/r/affiliate/google24'));
  assert.equal((await (await start('login', visit)).callback()).status, 303);
  assert.equal((await (await start('login', visit)).callback()).status, 303);
  assert.equal(app.db.prepare('SELECT count(*) n FROM affiliate_customers').get().n, 1);
  app.db.prepare('UPDATE affiliate_visits SET at=at-61*86400000').run();
  assert.equal(
    (
      await call(
        '/api/register',
        'POST',
        { email: 'expired@example.test', password: 'good password here', name: '만료 확인' },
        visit,
      )
    ).status,
    200,
  );
  assert.equal(app.db.prepare('SELECT count(*) n FROM affiliate_customers').get().n, 1);
});
