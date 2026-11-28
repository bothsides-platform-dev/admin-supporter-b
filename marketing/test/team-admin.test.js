import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rm, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { DatabaseSync } from 'node:sqlite';
import { initAccess } from '../server/access.js';
import { initSocial } from '../server/social.js';
import { initTeamAdmin } from '../server/team-admin.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'team-test-')),
    requests = [];
  const app = createApp({
    dataDir: dir,
    origin: 'https://studio.test',
    env: {
      X_CLIENT_ID: 'test',
      X_CLIENT_SECRET: 'test',
      RESEND_API_KEY: 'test',
      AUTOMATION_EMAIL_FROM: 'team@example.test',
    },
    request: async (url, opts) => {
      const u = new URL(url);
      requests.push({ u, opts });
      if (u.hostname === 'api.resend.com') return Response.json({ id: 'mail' });
      if (u.pathname.endsWith('/oauth2/token')) return Response.json({ access_token: 'test-only' });
      if (u.pathname === '/2/users/me')
        return Response.json({ data: { id: 'account-1', username: '첫번째' } });
      if (u.pathname === '/2/tweets') return Response.json({ data: { id: 'tweet-' + requests.length } });
      throw Error(u.pathname);
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const user = async (name) => {
    const r = await fetch(url + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email: name + '@test.local', password: 'local-fixture-123' }),
    });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const client = { name, cookie };
    client.call = async (path, method = 'GET', body, workspace = client.ws, extra = {}) => {
      const res = await fetch(url + path, {
        method,
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          ...(workspace ? { 'X-Workspace-Id': workspace } : {}),
          ...extra,
        },
        body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
        redirect: 'manual',
      });
      return { status: res.status, data: res.status === 303 ? null : await res.json() };
    };
    const { data: s } = await client.call('/api/session');
    client.ws = s.workspaces[0].id;
    client.id = s.user.id;
    return client;
  };
  const owner = await user('owner'),
    member = await user('member'),
    other = await user('other');
  const invite = async (a, b, role = 'member', ws = a.ws) => {
    const issued = await a.call(
      '/api/team-admin/invites',
      'POST',
      { role, email: b.name + '@test.local', sendEmail: true },
      ws,
    );
    assert.equal(issued.status, 201, JSON.stringify(issued));
    const x = await b.call('/api/invites/accept', 'POST', { token: issued.data.url.split('/').pop() });
    assert.equal(x.status, 200);
    return issued.data.id;
  };
  const connect = async (a, ws) => {
    const grant = await a.call('/api/accounts/x/connect', 'POST', {}, ws);
    assert.equal(grant.status, 200);
    return a.call(
      '/oauth/x/callback?code=fixture&state=' + new URL(grant.data.url).searchParams.get('state'),
    );
  };
  return { app, dir, requests, owner, member, other, user, invite, connect };
}

test('targeted invites bind email and role, rotate on resend, and transfer authority independently across workspaces', async (t) => {
  const { owner, member, other, invite, requests, app } = await fixture(t);
  const call = (p, m, b) => owner.call('/api/team-admin' + p, m, b);
  const grant = await call('/invites', 'POST', {
    email: 'member@test.local',
    language: 'en',
    role: 'client',
    sendEmail: true,
  });
  assert.equal(grant.status, 201);
  assert.equal(grant.data.mail, 'sent');
  const hash = grant.data.url.split('/').pop();
  assert.match(JSON.parse(requests[0].opts.body).text, /seven days/);
  assert.equal((await other.call('/api/invites/accept', 'POST', { token: hash })).status, 403);
  const renewed = await call('/invites/' + grant.data.id + '/renew', 'POST', {});
  assert.equal(renewed.status, 201);
  assert.equal((await member.call('/api/invites/accept', 'POST', { token: hash })).status, 404);
  assert.equal(
    (await member.call('/api/invites/accept', 'POST', { token: renewed.data.url.split('/').pop() }))
      .status,
    200,
  );
  assert.equal((await member.call('/api/team', 'GET', undefined, owner.ws)).status, 403);
  assert.deepEqual((await member.call('/api/team-admin', 'GET', undefined, owner.ws)).data.people, []);
  assert.equal((await call('')).data.invitations[0].state, 'accepted');
  assert.equal(
    (await call('/members/' + member.id, 'PATCH', { role: 'admin', expectedRole: 'client' })).status,
    200,
  );
  assert.equal(
    (await call('/members/' + member.id, 'PATCH', { role: 'member', expectedRole: 'client' })).status,
    409,
  );
  const late = await call('/invites', 'POST', { email: 'late@test.local', role: 'member' });
  app.db.prepare('UPDATE team_invites SET expires=0 WHERE id=?').run(late.data.id);
  assert.equal((await call('')).data.invitations.find((i) => i.id === late.data.id).state, 'expired');
  assert.equal((await call('/invites/' + late.data.id + '/renew', 'POST', {})).status, 201);
  assert.equal((await call('/invites/' + late.data.id, 'DELETE')).status, 200);
  assert.equal((await call('')).data.invitations.find((i) => i.id === late.data.id).state, 'revoked');
  const dest = (await call('/workspaces', 'POST', { name: '두 번째' })).data.id;
  await invite(owner, other, 'member', dest);
  assert.equal(
    (await member.call('/api/team-admin/organization', 'PATCH', { name: 'x' }, owner.ws)).status,
    403,
  );
  assert.equal(
    (
      await member.call(
        '/api/team-admin/members/' + owner.id,
        'DELETE',
        { expectedRole: 'owner' },
        owner.ws,
      )
    ).status,
    403,
  );
  assert.equal(
    (await call('/members/' + member.id + '/owner', 'PATCH', { expectedRole: 'admin' })).status,
    200,
  );
  assert.equal((await call('')).data.role, 'admin');
  assert.equal((await call('/organization/owner', 'PATCH', { userId: member.id })).status, 200);
  assert.equal((await call('/organization', 'PATCH', { name: '실패' })).status, 403);
  assert.equal(
    (await member.call('/api/team-admin/organization', 'PATCH', { name: '새 조직 이름' }, owner.ws))
      .status,
    200,
  );
  assert.equal(
    (await other.call('/api/team-admin', 'GET', undefined, dest)).data.organization.name,
    '새 조직 이름',
  );
  assert.equal(
    (
      await member.call(
        '/api/team-admin/members/' + other.id,
        'DELETE',
        { expectedRole: 'member' },
        dest,
      )
    ).status,
    200,
  );
  assert.equal((await other.call('/api/posts', 'GET', undefined, dest)).status, 403);
});

test('an account move isolates variants, bytes and messages, transfers receipts and validates approval without duplicate publishing', async (t) => {
  const { owner, member, other, invite, connect, app, dir, requests } = await fixture(t),
    { db } = app;
  const call = (p, m, b, ws) => owner.call('/api/team-admin' + p, m, b, ws);
  const destination = (await call('/workspaces', 'POST', { name: '두 번째' })).data.id;
  await invite(owner, member, 'client');
  await invite(owner, other, 'admin', destination);
  assert.equal((await connect(member, owner.ws)).status, 303);
  const account = (await owner.call('/api/accounts')).data.accounts[0].id;
  assert.equal((await connect(other, destination)).status, 409);
  await invite(owner, other, 'member');
  assert.equal((await connect(other, owner.ws)).status, 403);
  db.prepare(
    'INSERT INTO social_accounts(id,workspace_id,channel,external_id,name,credentials) VALUES(?,?,?,?,?,?)',
  ).run('other', owner.ws, 'x', 'second', '다른 채널', 'unused');
  const group = (await call('/groups', 'POST', { name: '마케팅' })).data.id;
  assert.equal((await call('/accounts/' + account + '/group', 'PATCH', { groupId: group })).status, 200);
  const channels = (await owner.call('/api/accounts')).data.accounts;
  assert.equal(channels.find((a) => a.id === account).groupName, '마케팅');
  assert.equal(
    (
      await other.call(
        '/api/team-admin/accounts/' + account + '/group',
        'PATCH',
        { groupId: group },
        destination,
      )
    ).status,
    404,
  );
  const target = { channel: 'x', accountId: account },
    second = { channel: 'x', accountId: 'other', text: '이전 팀만 보는 두 번째 채널 원고' };
  const write = (data) => owner.call('/api/posts', 'POST', data);
  const published = await write({
    text: '이미 발행한 글',
    targets: [target],
    status: 'scheduled',
    publishNow: true,
  });
  await app.runDue();
  assert.equal((await owner.call('/api/posts/' + published.data.id)).data.status, 'published');
  const scheduled = await write({
    text: '공유 원고',
    targets: [target, second],
    status: 'scheduled',
    scheduledAt: new Date(Date.now() + 360000).toISOString(),
  });
  const bytes = Buffer.from('image fixture');
  const f = await owner.call('/api/media', 'POST', bytes, owner.ws, {
    'X-File-Name': 'private.png',
    'Content-Type': 'image/png',
  });
  const draft = await write({
    text: '원본 공통 원고',
    targets: [
      { ...target, text: '선택된 원고', media: [{ type: 'image', mediaId: f.data.id }] },
      second,
    ],
  });
  assert.equal(draft.status, 201);
  db.prepare(
    "INSERT INTO engagement_events VALUES('msg',?, 'dm','r','p','사용자','이전 팀 DM','',?)",
  ).run(account, Date.now());
  db.prepare(
    "INSERT INTO personas(id,workspace_id,account_id,slot,name,voice,hook,structure,cta) VALUES('ps',?,?,1,'브랜드','tone','hook','layout','cta')",
  ).run(owner.ws, account);
  const historical = await write({
    title: '기존 복수 채널 발행',
    text: '보관 원고',
    targets: [target, second],
  });
  db.prepare("UPDATE posts SET status='failed' WHERE id=?").run(historical.data.id);
  const saveReceipt = db.prepare(
    'INSERT INTO deliveries(post_id,account_id,status,external_id,updated) VALUES(?,?,?,?,?)',
  );
  saveReceipt.run(historical.data.id, account, 'sent', 'old-thread', Date.now() - 1000);
  saveReceipt.run(historical.data.id, 'other', 'failed', null, Date.now() - 1000);
  db.prepare("INSERT INTO thread_parts VALUES(?,?,0,'sent','old-thread','previous')").run(
    historical.data.id,
    account,
  );
  const path = '/accounts/' + account + '/';
  assert.equal((await call(path + 'preview', 'POST', { destination: member.ws })).status, 403);
  const before = await call(path + 'preview', 'POST', { destination });
  assert.equal(before.data.shared, 3);
  assert.equal(before.data.personas, 1);
  assert.equal(before.data.files, 1);
  const changed = await owner.call('/api/posts/' + draft.data.id, 'PATCH', {
    version: draft.data.version,
    title: '수정된 초안',
  });
  assert.equal(changed.status, 200);
  assert.equal(
    (await call(path + 'move', 'POST', { destination, revision: before.data.revision })).status,
    409,
  );
  const revision = (await call(path + 'preview', 'POST', { destination })).data.revision;
  db.prepare(
    "INSERT INTO engagement_actions(id,event,kind,request_key,payload,expires,state,updated) VALUES('inflight','msg','dm','a','{}',0,'sending',?)",
  ).run(Date.now());
  assert.equal((await call(path + 'move', 'POST', { destination, revision })).status, 409);
  db.exec("UPDATE engagement_actions SET state='sent'");
  assert.equal(
    (
      await owner.call(
        '/api/approvals/settings',
        'PATCH',
        { version: 0, mode: 'one', reviewers: [], approvers: [other.id] },
        destination,
      )
    ).status,
    200,
  );
  const approvedPreview = (await call(path + 'preview', 'POST', { destination })).data;
  db.prepare(
    "INSERT INTO repost_jobs(post,account,workspace_id,original,due,status,updated) VALUES(?,?,?,?,?,'sending',?)",
  ).run(published.data.id, account, owner.ws, 'remote-original', Date.now() + 60000, Date.now());
  assert.equal(
    (await call(path + 'move', 'POST', { destination, revision: approvedPreview.revision })).status,
    409,
  );
  db.prepare("UPDATE repost_jobs SET status='queued' WHERE post=?").run(published.data.id);
  const move = await call(path + 'move', 'POST', { destination, revision: approvedPreview.revision });
  assert.equal(move.status, 200, JSON.stringify(move));
  assert.equal(
    (await call(path + 'move', 'POST', { destination, revision: approvedPreview.revision })).status,
    404,
  );
  assert.equal(
    db.prepare('SELECT status FROM repost_jobs WHERE post=?').get(published.data.id).status,
    'cancelled',
  );
  const oldDraft = (await owner.call('/api/posts/' + draft.data.id)).data;
  assert.deepEqual(oldDraft.targets, [second]);
  assert.equal(oldDraft.text, '원본 공통 원고');
  const moved = db
    .prepare("SELECT * FROM posts WHERE workspace_id=? AND status='draft'")
    .get(destination);
  assert.equal(moved.text, '선택된 원고');
  assert.ok(!moved.targets.includes('이전 팀만'));
  const mediaId = JSON.parse(moved.targets)[0].media[0].mediaId;
  assert.notEqual(mediaId, f.data.id);
  assert.deepEqual(await readFile(join(dir, 'media', mediaId)), bytes);
  assert.equal((await owner.call('/api/posts/' + published.data.id)).status, 404);
  assert.equal(
    (await other.call('/api/posts/' + published.data.id, 'GET', undefined, destination)).data.status,
    'published',
  );
  const receipts = (await other.call('/api/deliveries', 'GET', undefined, destination)).data;
  assert.ok(receipts.some((r) => r.externalId?.startsWith('tweet-')));
  const historic = receipts.find((r) => r.externalId === 'old-thread');
  assert.equal(historic.parts[0].externalId, 'old-thread');
  assert.equal(
    (await other.call('/api/posts/' + historic.postId, 'GET', undefined, destination)).data.status,
    'published',
  );
  assert.equal((await owner.call('/api/posts/' + historical.data.id)).data.status, 'failed');
  assert.equal((await owner.call('/api/posts/' + scheduled.data.id)).data.targets.length, 1);
  const movedSchedule = db
    .prepare("SELECT * FROM posts WHERE workspace_id=? AND status='pending_approval'")
    .get(destination);
  assert.equal(movedSchedule.author_id, owner.id);
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM engagement_events WHERE account=?').get(account).n,
    0,
  );
  assert.equal(
    db.prepare('SELECT workspace_id FROM personas WHERE id=?').get('ps').workspace_id,
    destination,
  );
  assert.equal(
    (await other.call('/api/team-admin/archives/' + move.data.archive, 'GET', undefined, destination))
      .status,
    404,
  );
  const archive = await call('/archives/' + move.data.archive);
  assert.ok(archive.data.some((x) => x.record.body === '이전 팀 DM'));
  const queue = (await other.call('/api/approvals', 'GET', undefined, destination)).data.items;
  const result = await other.call(
    '/api/approvals/' + queue[0].id + '/decision',
    'POST',
    { action: 'approve', version: queue[0].version },
    destination,
  );
  assert.equal(result.status, 200, JSON.stringify(result));
  db.prepare('UPDATE posts SET scheduled_at=? WHERE id=?').run(
    new Date(Date.now() - 1000).toISOString(),
    movedSchedule.id,
  );
  await Promise.all([app.runDue(), app.runDue()]);
  assert.equal(requests.filter((r) => r.u.pathname === '/2/tweets').length, 2);
  assert.equal(
    (await other.call('/api/posts/' + movedSchedule.id, 'GET', undefined, destination)).data.status,
    'published',
  );
});

test('reopening a legacy database preserves workspace owners and existing unused invitation links', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initAccess(db);
  initSocial(db);
  db.exec(`INSERT INTO users VALUES('a','a@test.local','A','unused'),('b','b@test.local','B','unused');
    INSERT INTO workspaces VALUES('one','A1'),('two','A2'),('three','B1');
    INSERT INTO members VALUES('one','a','owner'),('two','a','owner'),('three','b','owner');
    INSERT INTO invites VALUES('old-token-hash','one','member',9999999999999);`);
  initTeamAdmin(db);
  initTeamAdmin(db);
  assert.equal(db.prepare('SELECT count(*) AS n FROM organizations').get().n, 2);
  const org = (id) => db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(id).org;
  assert.equal(org('one'), org('two'));
  assert.notEqual(org('one'), org('three'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_invites').get().n, 1);
  assert.equal(
    db.prepare('SELECT state FROM team_invites WHERE hash=?').get('old-token-hash').state,
    'pending',
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM invites').get().n, 1);
});
