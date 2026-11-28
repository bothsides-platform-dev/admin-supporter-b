import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'banned-editors-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async () => {
      throw Error('No external request is expected');
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { force: true, recursive: true });
  });
  const reg = await fetch(origin + '/api/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'editor', email: 'editor@banned.test', password: 'banned editor test' }),
  });
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const ws = (await (await fetch(origin + '/api/session', { headers: { cookie } })).json()).workspaces[0].id;
  const call = async (path, body, method = 'POST') => {
    const res = await fetch(origin + path, {
      method,
      headers: { cookie, 'x-workspace-id': ws, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  return { app, call, ws };
}

const srt = '1\n00:00:05,000 --> 00:00:07,000\n최저가 보장\n\n2\n00:00:20,000 --> 00:00:22,000\n업계1위 서비스\n\n3\n00:01:30,000 --> 00:01:32,000\n최저가 마감\n';

test('a clip check reports banned words in the name and in subtitles inside the chosen window', async (t) => {
  const { app, call, ws } = await setup(t);
  const none = await call('/api/videos/clip-check', { title: '최저가 클립', start: 0, end: 30, subtitles: srt });
  assert.deepEqual(none.data, { total: 0, items: [] });
  assert.equal((await call('/api/personas/settings', { version: 0, terms: ['최저가', '업계 1위'], locales: [] }, 'PUT')).status, 200);

  const file = await call('/api/videos/clip-check', {
    title: '오늘의 최저가',
    start: 10,
    end: 95,
    subtitleTime: 'source',
    subtitles: srt,
  });
  assert.equal(file.status, 200, JSON.stringify(file.data));
  // The cue at 5 seconds is outside the window; the others are reported in clip time.
  assert.deepEqual(
    file.data.items.map((i) => [i.label, i.term, i.at]),
    [
      ['클립 이름', '최저가', null],
      ['자막 0:10', '업계 1위', 10],
      ['자막 1:20', '최저가', 80],
    ],
  );
  assert.deepEqual([file.data.items[0].start, file.data.items[0].end], [4, 7]);

  app.db
    .prepare(
      `INSERT INTO video_analyses(id,workspace_id,request_id,source_id,transcript,transcript_source,max_length,candidate_count,status,created)
       VALUES('an',?,'r','src',?,'uploaded',90,3,'done','2026-11-25')`,
    )
    .run(ws, srt);
  const saved = await call('/api/videos/clip-check', { title: '', start: 0, end: 30, analysisId: 'an', subtitles: srt });
  assert.deepEqual(
    saved.data.items.map((i) => [i.label, i.at]),
    [
      ['자막 0:05', 5],
      ['자막 0:20', 20],
    ],
  );
  const other = await call('/api/videos/clip-check', { title: '', start: 0, end: 30, analysisId: 'missing' });
  assert.equal(other.data.total, 0);
});
