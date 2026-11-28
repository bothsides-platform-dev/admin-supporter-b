import { createApp } from '../../server/app.js';
import { seal } from '../../server/social.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

export async function inboxFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'inbox-feeds-'));
  const state = {
    scope: 'dm.read dm.write users.read tweet.read offline.access',
    profile: '10',
    dm: [],
    mentions: [],
    threadMentions: [],
    calls: [],
    sends: [],
    errors: [],
    failure: 0,
    now: Date.now(),
  };
  const date = (i) => new Date(state.now + i).toISOString();
  const msg = (id, text, sender = '30', cid = '10-30', stamp = 0) => ({
    id,
    event_type: 'MessageCreate',
    sender_id: sender,
    dm_conversation_id: cid,
    text,
    created_at: date(stamp),
  });
  state.dm.push(
    msg('101', '매장 문의', '30', '10-30', -10),
    msg('102', '주말에도 여나요?'),
    msg('103', '다른 대화', '40', '10-40', -10),
  );
  state.mentions.push({ id: '200', author_id: '40', text: '@studio 공개 멘션', created_at: date(0) });
  state.threadMentions.push({
    id: '300',
    username: 'writer',
    text: 'Threads에서 언급했어요',
    timestamp: date(0),
  });
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {
      SOCIAL_INBOX: '1',
      SOCIAL_MESSAGING: '1',
      X_CLIENT_ID: 'client',
      X_CLIENT_SECRET: 'fixture',
      META_WEBHOOK_VERIFY_TOKEN: 'webhook',
      INSTAGRAM_CLIENT_SECRET: 'ig-fixture',
      THREADS_CLIENT_ID: 'threads',
      THREADS_CLIENT_SECRET: 'threads-fixture',
    },
    request: async (input, init) => {
      try {
        const u = new URL(input),
          path = u.pathname,
          auth = init.headers.Authorization;
        state.calls.push([path, auth]);
        if (u.hostname === 'api.x.com') {
          if (path === '/2/oauth2/token')
            return Response.json({
              access_token: 'dm-token',
              refresh_token: 'dm-refresh',
              expires_in: 7200,
              scope: state.scope,
            });
          if (path === '/2/users/me')
            return Response.json({ data: { id: state.profile, username: 'studio' } });
          if (path === '/2/dm_events') {
            assert.equal(auth, 'Bearer dm-token');
            assert.equal(u.searchParams.get('expansions'), 'sender_id');
            assert.equal(u.searchParams.get('event_types'), 'MessageCreate');
            assert.ok(!u.searchParams.get('dm_event.fields').split(',').includes('sender_id'));
            const next = Boolean(u.searchParams.get('pagination_token'));
            const data = state.paged && !next ? state.dm.slice(0, 1) : state.dm;
            return Response.json({
              data,
              includes: {
                users: [
                  { id: '30', username: '고객' },
                  { id: '40', username: '협업팀' },
                ],
              },
              meta: {
                result_count: data.length,
                ...(state.paged && !next ? { next_token: 'valid-second-page' } : {}),
              },
            });
          }
          if (path === '/2/users/10/mentions') {
            assert.equal(auth, 'Bearer posts-token');
            return Response.json({
              data: state.mentions,
              meta: { result_count: state.mentions.length },
            });
          }
          if (path === '/2/tweets' || path.startsWith('/2/dm_conversations/')) {
            const dm = path.includes('dm_conversations');
            assert.equal(auth, dm ? 'Bearer dm-token' : 'Bearer posts-token');
            const payload = JSON.parse(init.body);
            state.sends.push({ path, payload });
            if (state.failure) return Response.json({}, { status: state.failure });
            const id = String(800 + state.sends.length);
            const cid = path.split('/')[3];
            if (dm) state.dm.push(msg(id, payload.text, '10', cid, Date.now() - state.now));
            return Response.json({ data: dm ? { dm_event_id: id, dm_conversation_id: cid } : { id } });
          }
        }
        if (u.hostname.startsWith('graph.threads.')) {
          assert.equal(auth, 'Bearer threads-token');
          if (path.endsWith('/me/mentions')) return Response.json({ data: state.threadMentions });
          if (path.endsWith('/me/threads')) {
            state.sends.push({ path, payload: Object.fromEntries(init.body) });
            return Response.json({ id: '310' });
          }
        }
        if (u.hostname === 'graph.facebook.com') {
          assert.equal(auth, 'Bearer ig-page');
          if (path.endsWith('/me')) return Response.json({ id: '444' });
          if (path.endsWith('/444/subscribed_apps')) return Response.json({ success: true });
          if (path.endsWith('/50')) {
            const fields = u.searchParams.get('fields');
            if (fields.startsWith('mentioned_comment.comment_id(777)'))
              return Response.json({
                id: '50',
                mentioned_comment: {
                  id: '777',
                  username: '방문객',
                  text: '@studio 댓글',
                  timestamp: date(0),
                },
              });
            if (fields.startsWith('mentioned_media.media_id(888)'))
              return Response.json({
                id: '50',
                mentioned_media: {
                  id: '888',
                  username: '방문객',
                  caption: '@studio 캡션',
                  timestamp: date(0),
                },
              });
          }
        }
        throw Error('예상하지 못한 모의 API ' + u.hostname + path);
      } catch (error) {
        state.errors.push(error);
        return Response.json({}, { status: 500 });
      }
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port;
  async function register(name) {
    const response = await fetch(url + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email: name + '@test.local', password: 'fixture-test-12345' }),
    });
    const cookie = response.headers.get('set-cookie').split(';')[0];
    async function call(path, body, workspace) {
      const res = await fetch(url + path, {
        redirect: 'manual',
        method: body ? 'POST' : 'GET',
        headers: {
          cookie,
          'Content-Type': 'application/json',
          ...(workspace ? { 'X-Workspace-Id': workspace } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return {
        status: res.status,
        location: res.headers.get('location'),
        data: res.status === 303 ? null : await res.json(),
      };
    }
    const { data: s } = await call('/api/session');
    return { cookie, call, ws: s.workspaces[0].id, id: s.user.id };
  }
  const owner = await register('owner');
  const key = await readFile(join(dir, 'credential.key'));
  for (const [id, provider, remote, token] of [
    ['account-x', 'x', '10', 'posts-token'],
    ['account-threads', 'threads', '20', 'threads-token'],
    ['account-ig', 'instagram', '50', 'ig-token'],
  ])
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run(
        id,
        owner.ws,
        provider,
        remote,
        'studio',
        seal({ access: token, ...(provider === 'instagram' ? { page: 'ig-page' } : {}) }, key),
      );
  async function grant() {
    const res = await owner.call('/api/accounts/x/connect', { dmAccount: 'account-x' }, owner.ws);
    assert.equal(res.status, 200, JSON.stringify(res));
    const q = new URL(res.data.url).searchParams;
    assert.ok(q.get('scope').includes('dm.read'));
    assert.ok(q.get('code_challenge'));
    return owner.call('/oauth/x/callback?code=mock&state=' + q.get('state'));
  }
  async function hook(signature = true) {
    const payload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: '50',
          time: Math.floor(Date.now() / 1000),
          changes: [
            { field: 'mentions', value: { media_id: '888' } },
            { field: 'mentions', value: { media_id: '888', comment_id: '777' } },
          ],
        },
      ],
    });
    return fetch(url + '/webhooks/meta/instagram', {
      method: 'POST',
      headers: {
        'X-Hub-Signature-256':
          'sha256=' +
          createHmac('sha256', signature ? 'ig-fixture' : 'incorrect')
            .update(payload)
            .digest('hex'),
      },
      body: payload,
    });
  }
  async function close() {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(state.errors, []);
  }
  return { app, state, url, owner, register, grant, hook, close };
}
