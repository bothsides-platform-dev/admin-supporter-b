import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxFixture } from '../e2e/fixtures/inbox-feeds.js';

const refresh = (kind) => ({ accountId: 'account-x', kind });
const decision = (text, key = 'once') => ({ text, requestId: key });

test('separate scoped X OAuth, manual and paginated DM inbox, uncertain delivery, team isolation and text mentions', async (t) => {
  const f = await inboxFixture();
  t.after(f.close);
  const { app, state, owner } = f;
  const call = (path, body) => owner.call('/api/inbox' + path, body, owner.ws);
  assert.equal((await call('/refresh', refresh('dm'))).status, 409);
  const regular = await owner.call('/api/accounts/x/connect', {}, owner.ws);
  assert.doesNotMatch(new URL(regular.data.url).searchParams.get('scope'), /dm\./);
  state.profile = '99';
  assert.equal((await f.grant()).status, 403);
  state.profile = '10';
  state.scope = 'tweet.read dm.read users.read';
  assert.equal((await f.grant()).status, 403);
  state.scope += ' dm.write offline.access';
  assert.equal((await f.grant()).location, '/#inbox');
  state.paged = true;
  assert.equal(await app.runInboxQueue(), false);
  let r = await call('/refresh', refresh('dm'));
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.data.pending, true);
  await app.runInboxQueue();
  assert.equal(await app.runInboxQueue(), false);
  const records = (await call('?kind=dm')).data;
  assert.equal(records.total, 2);
  const item = records.items.find((i) => i.conversation === '10-30');
  assert.equal(item.body, '주말에도 여나요?');
  assert.equal((await call('?kind=dm&q=' + encodeURIComponent('매장 문의'))).data.items[0].id, item.id);
  assert.equal((await call('/' + item.id + '/history')).data.length, 2);
  assert.equal((await call('/refresh', refresh('dm'))).status, 429);
  const other = await f.register('other');
  assert.equal(
    (await other.call('/api/inbox/' + item.id + '/history', undefined, other.ws)).status,
    404,
  );
  app.db.prepare("INSERT INTO members VALUES(?,?,'client')").run(owner.ws, other.id);
  assert.equal((await other.call('/api/inbox?kind=dm', undefined, owner.ws)).data.total, 0);
  assert.equal(
    (await other.call('/api/inbox/' + item.id + '/history', undefined, owner.ws)).status,
    403,
  );
  assert.equal(
    (await other.call('/api/accounts/x/connect', { dmAccount: 'account-x' }, owner.ws)).status,
    403,
  );
  const dmPath = '/' + item.id + '/reply';
  state.failure = 503;
  assert.equal((await call(dmPath, decision('답장'))).status, 502);
  assert.equal((await call(dmPath, decision('답장', 'new'))).status, 409);
  assert.equal(state.sends.length, 1);
  await call('/' + item.id + '/confirm', { absent: true });
  state.failure = 0;
  assert.equal((await call(dmPath, decision('답장'))).status, 201);
  assert.equal((await call(dmPath, decision('답장'))).status, 200);
  assert.deepEqual(state.sends[1], {
    path: '/2/dm_conversations/10-30/messages',
    payload: { text: '답장' },
  });
  app.db.exec("UPDATE inbox_sync SET synced=0 WHERE post='@dm'");
  state.paged = false;
  await call('/refresh', refresh('dm'));
  assert.equal(
    (await call('/' + item.id + '/history')).data.filter((row) => row.body === '답장').length,
    1,
  );
  assert.equal((await call('?kind=dm&state=unanswered')).data.total, 1);
  assert.equal((await call('/refresh', refresh('mention'))).status, 200);
  const m = (await call('?kind=mention')).data.items[0];
  assert.equal((await call('/' + m.id + '/reply', decision('멘션 답변'))).status, 201);
  assert.deepEqual(state.sends.at(-1).payload, {
    text: '멘션 답변',
    reply: { in_reply_to_tweet_id: '200' },
  });
  assert.equal(app.db.prepare('SELECT count(*) n FROM notice_events').get().n, 0);
  app.db.prepare('UPDATE social_accounts SET workspace_id=? WHERE id=?').run(other.ws, 'account-x');
  assert.equal(app.db.prepare('SELECT count(*) n FROM inbox_dm_grants').get().n, 0);
  assert.equal((await other.call('/api/inbox?kind=dm', undefined, other.ws)).data.total, 0);
  assert.equal(
    (await other.call('/api/inbox/' + item.id + '/history', undefined, other.ws)).status,
    404,
  );
});

test('a verified Instagram webhook hydrates the mentioned comment and caption once; Threads collects posts and publishes a reply', async (t) => {
  const f = await inboxFixture();
  t.after(f.close);
  const { app, state, owner } = f;
  const call = (path, body) => owner.call(path, body, owner.ws);
  const oauth = await call('/api/accounts/threads/connect', {});
  assert.match(new URL(oauth.data.url).searchParams.get('scope'), /threads_manage_mentions/);
  await call('/api/inbox/sync', { enabled: true });
  assert.equal((await call('/api/engagement/accounts/account-ig', { enabled: true })).status, 200);
  assert.equal((await f.hook(false)).status, 403);
  assert.equal((await f.hook()).status, 200);
  assert.equal((await f.hook()).status, 200);
  for (let n = 0; n < 3; n++) assert.equal(await app.runInboxQueue(), true);
  assert.equal(await app.runInboxQueue(), false);
  const list = (await call('/api/inbox?kind=mention')).data.items;
  assert.equal(list.length, 3);
  const ig = list.filter((r) => r.channel === 'instagram');
  assert.deepEqual(ig.map((r) => r.body).sort(), ['@studio 댓글', '@studio 캡션'].sort());
  assert.equal((await call('/api/inbox/' + ig[0].id + '/reply', decision('답장'))).status, 409);
  const th = list.find((r) => r.channel === 'threads');
  assert.equal((await call('/api/inbox/' + th.id + '/reply', decision('좋아요'))).status, 201);
  assert.equal(state.sends[0].payload.reply_to_id, '300');
  assert.equal(state.sends[0].payload.auto_publish_text, 'true');
});

test('Pro restriction applies to X DM and confirmed, rejected and uncertain link replies receive one applicable credit charge', async (t) => {
  const f = await inboxFixture();
  t.after(f.close);
  const { app, state, owner } = f;
  const call = (path, body) => owner.call('/api/inbox' + path, body, owner.ws);
  await f.grant();
  await call('/refresh', refresh('dm'));
  const dm = (await call('?kind=dm')).data.items[0];
  const db = app.db,
    org = db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(owner.ws).org;
  db.prepare("UPDATE billing_org SET enrolled=1,paid_plan='creator',start=?,end=? WHERE org=?").run(
    Date.now() - 10000,
    Date.now() + 86400000,
    org,
  );
  assert.equal((await call('/refresh', refresh('dm'))).status, 402);
  assert.equal((await call('?kind=dm')).data.total, 0);
  assert.equal((await call('/' + dm.id + '/history')).status, 403);
  assert.equal(
    (await owner.call('/api/accounts/x/connect', { dmAccount: 'account-x' }, owner.ws)).status,
    402,
  );
  await call('/refresh', refresh('mention'));
  const m = (await call('?kind=mention')).data.items[0];
  const path = '/' + m.id + '/reply';
  const spent = () =>
    db.prepare("SELECT COALESCE(sum(cost),0)n FROM billing_uses WHERE action='X 멘션 링크 답글'").get()
      .n;
  state.failure = 403;
  assert.equal((await call(path, decision('https://example.test/a', 'a'))).status, 502);
  assert.equal(spent(), 0);
  state.failure = 503;
  assert.equal((await call(path, decision('https://example.com/a', 'b'))).status, 502);
  assert.equal(spent(), 20);
  assert.equal((await call(path, decision('https://example.com/a', 'c'))).status, 409);
  await call('/' + m.id + '/confirm', { absent: true });
  assert.equal(spent(), 0);
  state.failure = 0;
  assert.equal((await call(path, decision('https://example.com/a', 'b'))).status, 201);
  assert.equal((await call(path, decision('https://example.com/a', 'b'))).status, 200);
  assert.equal(spent(), 20);
  assert.equal((await call(path, decision('짧은 답변', 'd'))).status, 201);
  assert.equal(spent(), 20);
});
