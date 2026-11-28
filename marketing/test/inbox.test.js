import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { Writable } from 'node:stream';
import { initInbox, handleInbox, runInboxQueue } from '../server/inbox.js';

const stamp = '2026-11-24T00:00:00Z';
const ytComment = (id, text, owner = 'person', parentId) => ({
  id,
  snippet: {
    textDisplay: text,
    authorDisplayName: owner,
    authorChannelId: { value: owner },
    publishedAt: stamp,
    ...(parentId ? { parentId } : {}),
  },
});

async function setup(t, responder) {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES('one'),('other');
    CREATE TABLE social_accounts(id TEXT PRIMARY KEY, workspace_id TEXT,channel TEXT,name TEXT,external_id TEXT);
    CREATE TABLE analytics_posts(account_id TEXT, external_id TEXT,title TEXT);
    CREATE TABLE posts(id TEXT PRIMARY KEY,workspace_id TEXT,title TEXT,text TEXT);
    CREATE TABLE deliveries(post_id TEXT,account_id TEXT,status TEXT,external_id TEXT);`);
  initInbox(db);
  const errors = [];
  const remote = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://test.local');
      assert.match(req.headers.authorization, /^Bearer account-/);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      const result = await responder(url, req.method, body);
      res.writeHead(result.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result.status ? result.data : result));
    } catch (err) {
      errors.push(err);
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve) => remote.listen(0, '127.0.0.1', resolve));
  const port = remote.address().port;
  t.after(async () => {
    db.close();
    remote.closeAllConnections();
    await new Promise((done) => remote.close(done));
    assert.deepEqual(errors, []);
  });
  const base = {
    db,
    env: { SOCIAL_INBOX: '1' },
    accountToken: async (a, purpose) => {
      assert.equal(purpose, 'inbox');
      return 'account-' + a.id;
    },
    request: (url, opts) => {
      const u = new URL(url);
      return fetch('http://127.0.0.1:' + port + '/' + u.hostname + u.pathname + u.search, opts);
    },
    generate: async () => '["안녕하세요", "반갑습니다", "감사합니다"]',
  };
  const account = (channel, analytics = true) => {
    db.prepare("INSERT INTO social_accounts VALUES (?,'one',?,?,?)").run(
      channel,
      channel,
      '계정',
      'owner-' + channel,
    );
    if (analytics)
      db.prepare('INSERT INTO analytics_posts VALUES(?,?,?)').run(
        channel,
        'post-' + channel,
        '제목 ' + channel,
      );
    else {
      db.prepare("INSERT INTO posts VALUES (?,'one',?,'')").run(channel, '제목 ' + channel);
      db.prepare("INSERT INTO deliveries VALUES (?,?,'sent',?)").run(
        channel,
        channel,
        'post-' + channel,
      );
    }
  };
  const route = async (path, method = 'GET', body = {}, workspaceId = 'one') => {
    const url = new URL(path, 'http://workspace.test');
    let result;
    let csv = '';
    const res = new Writable({
      write(chunk, enc, cb) {
        csv += String(chunk);
        cb();
      },
    });
    res.writeHead = () => res;
    assert.equal(
      await handleInbox({
        ...base,
        workspaceId,
        url,
        pathname: url.pathname,
        method,
        body,
        res,
        send: (status, data) => {
          result = { status, data };
        },
      }),
      true,
    );
    return csv ? { csv } : result;
  };
  return { base, account, route };
}

test('YouTube pages, nested replies, search, export, suggestions and idempotent replies work through inbox routes', async (t) => {
  let posts = 0;
  const { base, route, account } = await setup(t, (url, method, body) => {
    if (method === 'POST') {
      assert.equal(url.pathname, '/www.googleapis.com/youtube/v3/comments');
      assert.deepEqual(JSON.parse(body), { snippet: { parentId: 'c2', textOriginal: '안녕하세요' } });
      posts++;
      return { id: 'reply-id' };
    }
    if (url.pathname.endsWith('/commentThreads')) {
      assert.equal(url.searchParams.get('videoId'), 'post-youtube');
      if (url.searchParams.get('pageToken') === 'next')
        return {
          items: [
            {
              snippet: {
                topLevelComment: ytComment('c2', '=질문, "두 번째"'),
                totalReplyCount: 0,
                canReply: true,
              },
            },
          ],
        };
      return {
        nextPageToken: 'next',
        items: [
          {
            snippet: { topLevelComment: ytComment('c1', '첫 질문'), totalReplyCount: 1, canReply: true },
          },
        ],
      };
    }
    assert.equal(url.searchParams.get('parentId'), 'c1');
    return { items: [ytComment('r1', '원래 채널에서 답변', 'owner-youtube', 'c1')] };
  });
  account('youtube', false);
  assert.equal(await runInboxQueue(base), false);
  await route('/api/inbox/sync', 'POST', { enabled: true });
  for (let i = 0; i < 3; i++) assert.equal(await runInboxQueue(base), true);
  assert.equal(await runInboxQueue(base), false);
  const result = await route('/api/inbox?state=unanswered&q=' + encodeURIComponent('두 번째'));
  assert.equal(result.data.total, 1);
  const item = result.data.items[0];
  assert.equal(item.remote, 'c2');
  assert.equal(item.answered, 0);
  const answered = (await route('/api/inbox?state=answered')).data.items[0];
  assert.equal(answered.remote, 'c1');
  assert.equal(
    (await route('/api/inbox/' + answered.id + '/history')).data[0].body,
    '원래 채널에서 답변',
  );
  assert.match((await route('/api/inbox/export?state=unanswered')).csv, /"'=질문, ""두 번째"""/);
  const suggestions = await route('/api/inbox/' + item.id + '/suggest', 'POST');
  assert.equal(suggestions.data.suggestions.length, 3);
  assert.equal(posts, 0);
  await assert.rejects(
    route('/api/inbox/' + item.id + '/reply', 'POST', { requestId: 'R', text: '안녕하세요' }, 'other'),
    { status: 404 },
  );
  await route('/api/inbox/' + item.id + '/reply', 'POST', { requestId: 'R', text: '안녕하세요' });
  await route('/api/inbox/' + item.id + '/reply', 'POST', { requestId: 'R', text: '안녕하세요' });
  assert.equal(posts, 1);
  assert.equal((await route('/api/inbox?state=unanswered')).data.total, 0);
  await assert.rejects(
    route('/api/inbox/resolve', 'POST', { ids: [item.id, 'outside'], resolved: true }),
    { status: 404 },
  );
  assert.equal((await route('/api/inbox?state=resolved')).data.total, 0);
  await route('/api/inbox/resolve', 'POST', { ids: [item.id, answered.id], resolved: true });
  assert.equal((await route('/api/inbox?state=resolved')).data.total, 2);
  await route('/api/inbox/sync', 'POST', { enabled: false });
  assert.equal(await runInboxQueue(base), false);
});

test('Meta inbox uses each channel’s documented comment and reply endpoints', async (t) => {
  const replies = [];
  const { base, account, route } = await setup(t, (url, method, body) => {
    const path = url.pathname;
    if (method === 'POST') {
      const fields = new URLSearchParams(body);
      if (path.endsWith('/me/threads')) {
        assert.equal(fields.get('reply_to_id'), 'c-threads');
        assert.equal(fields.get('auto_publish_text'), 'true');
      } else {
        assert.equal(fields.get('message'), '답');
        assert.match(path, /\/c-(facebook\/comments|instagram\/replies)$/);
      }
      replies.push(path);
      return { id: 'out-' + replies.length };
    }
    if (path.endsWith('/post-facebook/comments'))
      return {
        data: [
          {
            id: 'c-facebook',
            from: { id: 'other', name: '사용자' },
            message: '질문',
            created_time: stamp,
          },
        ],
      };
    if (path.endsWith('/post-instagram/comments'))
      return {
        data: [
          { id: 'c-instagram', from: { id: 'other', username: 'user' }, text: '질문', timestamp: stamp },
        ],
      };
    if (path.endsWith('/post-threads/conversation'))
      return {
        data: [
          {
            id: 'c-threads',
            username: 'user',
            replied_to: { id: 'post-threads' },
            text: '질문',
            timestamp: stamp,
          },
        ],
      };
    assert.fail(path);
  });
  for (const c of ['facebook', 'instagram', 'threads']) account(c);
  await route('/api/inbox/sync', 'POST', { enabled: true });
  for (let i = 0; i < 3; i++) await runInboxQueue(base);
  const { data } = await route('/api/inbox');
  assert.equal(data.total, 3);
  for (const item of data.items)
    await route('/api/inbox/' + item.id + '/reply', 'POST', { requestId: 'new', text: '답' });
  assert.equal(replies.length, 3);
});

test('ambiguous send requires reconciliation before another reply can be sent', async (t) => {
  let failed = true,
    submissions = 0;
  const { base, account, route } = await setup(t, (url, method) => {
    if (method === 'GET')
      return {
        data: [{ id: 'c', from: { id: 'other', name: 'other' }, message: '질문', created_time: stamp }],
      };
    submissions++;
    return failed ? { status: 502, data: { error: true } } : { id: 'r' };
  });
  account('facebook');
  await route('/api/inbox/sync', 'POST', { enabled: true });
  await runInboxQueue(base);
  const item = (await route('/api/inbox')).data.items[0];
  const address = '/api/inbox/' + item.id;
  await assert.rejects(route(address + '/reply', 'POST', { requestId: 'a', text: '답' }));
  assert.equal((await route(address + '/history')).data[0].status, 'unknown');
  await assert.rejects(route(address + '/reply', 'POST', { requestId: 'b', text: '답' }), {
    status: 409,
  });
  assert.equal(submissions, 1);
  await route(address + '/confirm', 'POST', { absent: true });
  failed = false;
  await route(address + '/reply', 'POST', { requestId: 'a', text: '답' });
  assert.equal(submissions, 2);
});

test('the account’s scheduled first comment is stored as its own comment, not an unanswered one', async (t) => {
  const { base, account, route } = await setup(t, (url) => {
    if (url.pathname.endsWith('/post-instagram/comments'))
      return {
        data: [
          { id: 'c-own', text: '구매 링크는 프로필에 있어요', timestamp: stamp },
          { id: 'c-user', from: { id: 'other', username: 'user' }, text: '얼마예요?', timestamp: stamp },
        ],
      };
    assert.fail(url.pathname);
  });
  account('instagram');
  base.db.exec(`CREATE TABLE first_comments(post_id TEXT,account_id TEXT,remote TEXT,state TEXT);
    INSERT INTO first_comments VALUES('p','instagram','c-own','sent');`);
  await route('/api/inbox/sync', 'POST', { enabled: true });
  for (let i = 0; i < 3; i++) await runInboxQueue(base);
  const { data } = await route('/api/inbox');
  assert.deepEqual(
    data.items.map((i) => i.body),
    ['얼마예요?'],
  );
});
