import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../server/app.js';
import { balance, day } from '../server/billing-store.js';
import { finishVideoBilling } from '../server/video-billing.js';

const exec = promisify(execFile);
const installed = ['ffmpeg', 'ffprobe'].every(
  (name) => spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0,
);

async function setup(t, extraEnv = {}, request) {
  const dir = await mkdtemp(join(tmpdir(), 'video-billing-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { BILLING_MODE: 'managed', AI_API_KEY: 'fixture', AI_MODEL: 'fixture-writer', ...extraEnv },
    request:
      request ??
      (async () => {
        throw Error('No external request is expected');
      }),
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
    body: JSON.stringify({ name: 'editor', email: 'editor@video.test', password: 'video credit test' }),
  });
  assert.equal(reg.status, 200);
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const session = await (await fetch(origin + '/api/session', { headers: { cookie } })).json();
  const ws = session.workspaces[0].id;
  const org = app.db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(ws).org;
  const plan = (code) =>
    app.db
      .prepare('UPDATE billing_org SET paid_plan=?,start=?,end=? WHERE org=?')
      .run(code, Date.now() - 1000, Date.now() + 20 * day, org);
  plan('creator');
  const call = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(origin + path, {
      method,
      headers: { cookie, 'x-workspace-id': ws, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: await res.json() };
  };
  const source = async (seconds = 2) => {
    const id = randomUUID();
    await writeVideo(join(dir, 'media', id), seconds);
    app.db
      .prepare(
        "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,'source.mp4','video/mp4',10,'2026-11-20')",
      )
      .run(id, ws);
    return id;
  };
  const credits = () => balance(app.db, org).total;
  const uses = () =>
    app.db
      .prepare("SELECT action,cost,state FROM billing_uses WHERE request LIKE 'video:%' ORDER BY created,rowid")
      .all()
      .map((u) => ({ ...u }));
  return { app, dir, call, source, credits, uses, plan, org };
}
function writeVideo(path, seconds) {
  return exec('ffmpeg', [
    ...['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30'],
    ...['-f', 'lavfi', '-i', 'sine=f=440:r=44100', '-t', String(seconds)],
    ...['-c:v', 'libx264', '-c:a', 'aac', '-f', 'mp4', path],
  ]);
}
async function fetchJson(call, method, path, body) {
  const r = await call(path, body, method);
  assert.ok(r.status < 300, JSON.stringify(r.data));
  return r.data;
}
const clip = (sourceId, over = {}) => ({
  requestId: randomUUID(),
  title: '하이라이트',
  sourceId,
  start: 0.5,
  end: 1.5,
  aspect: '9:16',
  fit: 'contain',
  subtitles: '',
  ...over,
});

test(
  'a clip reserves its quoted render credits once, settles on success and refunds a failure or cancellation',
  { skip: !installed },
  async (t) => {
    const { app, dir, call, source, credits, uses } = await setup(t);
    const src = await source();
    const body = clip(src);
    const quote = await call('/api/videos/quote', { ...body, kind: 'clip' });
    assert.equal(quote.status, 200);
    assert.equal(quote.data.total, 5);
    assert.equal(quote.data.render, 5);
    assert.equal((await call('/api/videos', { ...body, maxCredits: 4 })).status, 409);
    const created = await call('/api/videos', { ...body, maxCredits: 5 });
    assert.ok(created.status < 300, JSON.stringify(created.data));
    const start = credits();
    assert.deepEqual(uses(), [{ action: '영상 렌더', cost: 5, state: 'video_pending' }]);
    // The same request is a replay, and the same request ID with different content is rejected.
    assert.equal((await call('/api/videos', { ...body, maxCredits: 5 })).data.id, created.data.id);
    assert.equal((await call('/api/videos', { ...body, title: '다른 이름' })).status, 409);
    assert.equal(credits(), start);
    assert.equal(await app.runVideoQueue(), true);
    const done = app.db.prepare('SELECT status,error FROM video_clips WHERE id=?').get(created.data.id);
    assert.equal(done.status, 'done', done.error);
    assert.deepEqual(uses(), [{ action: '영상 렌더', cost: 5, state: 'done' }]);
    assert.equal(credits(), start);
    // An identical clip requested again reuses the finished render without a charge.
    const again = await call('/api/videos/quote', { ...clip(src), kind: 'clip' });
    assert.equal(again.data.total, 0);
    assert.equal(again.data.existing, created.data.id);
    assert.equal((await call('/api/videos', clip(src))).data.id, created.data.id);
    assert.equal(credits(), start);

    const broken = await source();
    const failing = await call('/api/videos', clip(broken));
    assert.equal(credits(), start - 5);
    await writeVideo(join(dir, 'media', broken), 0.05);
    await app.runVideoQueue();
    assert.equal(app.db.prepare('SELECT status FROM video_clips WHERE id=?').get(failing.data.id).status, 'failed');
    assert.equal(credits(), start);
    assert.equal(uses().at(-1).state, 'refunded');
    await writeVideo(join(dir, 'media', broken), 2);
    assert.equal((await call('/api/videos/' + failing.data.id + '/retry', {})).status, 202);
    assert.equal(credits(), start - 5);
    await app.runVideoQueue();
    assert.equal(app.db.prepare('SELECT status FROM video_clips WHERE id=?').get(failing.data.id).status, 'done');
    assert.equal(credits(), start - 5);

    const queued = await call('/api/videos', clip(src, { start: 0, end: 1 }));
    assert.equal(credits(), start - 10);
    assert.equal((await call('/api/videos/clip/' + queued.data.id + '/cancel', {})).status, 200);
    assert.equal(credits(), start - 5);
    assert.equal(await app.runVideoQueue(), false);
    assert.deepEqual(
      uses().map((u) => u.state),
      ['done', 'refunded', 'done', 'refunded'],
    );
  },
);

test('a variable-length render reserves the upper price and restores the difference after a shorter output', { skip: !installed }, async (t) => {
  const { app, call, source, credits, uses } = await setup(t);
  const src = await source(0.2);
  const body = clip(src, { start: 0, end: 95, removeSilence: true });
  const quote = await call('/api/videos/quote', { ...body, kind: 'clip' });
  assert.equal(quote.data.total, 10);
  assert.equal(quote.data.maximum, true);
  const created = await call('/api/videos', body);
  const start = credits();
  app.db.prepare("UPDATE video_clips SET status='done' WHERE id=?").run(created.data.id);
  finishVideoBilling(app.db, created.data.id, true, 61);
  assert.equal(credits(), start + 5);
  assert.deepEqual(uses(), [{ action: '영상 렌더', cost: 5, state: 'done' }]);
  // Settling again cannot restore the same reservation twice.
  finishVideoBilling(app.db, created.data.id, true, 61);
  assert.equal(credits(), start + 5);
});

test('source analysis is priced per started minute, and video work needs a content plan and enough credits', { skip: !installed }, async (t) => {
  const { app, call, source, credits, plan, org } = await setup(t);
  const src = await source();
  const analysis = await call('/api/videos/quote', { kind: 'analysis', sourceId: src, requestId: randomUUID() });
  assert.equal(analysis.status, 200, JSON.stringify(analysis.data));
  assert.equal(analysis.data.analysis, 11);
  assert.equal(analysis.data.total, 11);
  plan('rank');
  const ranked = await call('/api/videos', clip(src));
  assert.equal(ranked.status, 402);
  assert.match(ranked.data.error, /순위 전용/);
  assert.equal(app.db.prepare('SELECT count(*) n FROM video_clips').get().n, 0);
  plan('creator');
  assert.ok((await call('/api/videos', clip(src, { start: 0.1 }))).status < 300);
  app.db.prepare('UPDATE billing_lots SET remaining=2 WHERE org=?').run(org);
  const poor = await call('/api/videos', clip(src, { start: 0.2 }));
  assert.equal(poor.status, 402);
  assert.match(poor.data.error, /크레딧이 부족/);
  assert.equal(credits(), 2);
  assert.equal(app.db.prepare('SELECT count(*) n FROM video_clips').get().n, 1);
});

test('re-rendering unchanged scenes after a title edit copies the earlier output without a charge', { skip: !installed }, async (t) => {
  const { app, call, credits, uses } = await setup(t);
  const project = {
    requestId: randomUUID(),
    title: '첫 제목',
    voice: 'none',
    scenes: [{ duration: 1, background: '#00aa00' }],
  };
  const created = await call('/api/videos/scenes', project);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  const first = await call('/api/videos/scenes/quote', { projectId: id });
  assert.equal(first.data.total, 5);
  assert.equal((await call('/api/videos/scenes/' + id + '/render', { version: 1, requestId: randomUUID() })).status, 202);
  const start = credits();
  assert.equal(await app.runVideoQueue(), true);
  const job = app.db.prepare('SELECT status,error,result_id FROM video_scene_jobs').get();
  assert.equal(job.status, 'done', job.error);
  const edited = await fetchJson(call, 'PUT', '/api/videos/scenes/' + id, { ...project, version: 1, title: '바꾼 제목' });
  assert.equal(edited.version, 2);
  const second = await call('/api/videos/scenes/quote', { projectId: id });
  assert.equal(second.data.total, 0);
  assert.equal((await call('/api/videos/scenes/' + id + '/render', { version: 2, requestId: randomUUID() })).status, 202);
  assert.equal(await app.runVideoQueue(), true);
  const jobs = app.db.prepare('SELECT status,result_id FROM video_scene_jobs ORDER BY version').all();
  assert.deepEqual(jobs.map((j) => j.status), ['done', 'done']);
  assert.notEqual(jobs[1].result_id, jobs[0].result_id);
  assert.equal(credits(), start);
  assert.deepEqual(uses(), [{ action: '영상 렌더', cost: 5, state: 'done' }]);
});

test('narration charges 5 for a project voice once, 1 per 100 characters for an edited scene and nothing for failed speech', { skip: !installed }, async (t) => {
  const voiceFile = join(tmpdir(), 'video-billing-voice-' + randomUUID() + '.mp3');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.45', '-c:a', 'libmp3lame', voiceFile]);
  const audio = await readFile(voiceFile);
  await rm(voiceFile, { force: true });
  const tts = { calls: 0, status: 200 };
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    tts.calls++;
    res.writeHead(tts.status, { 'Content-Type': 'audio/mpeg' });
    res.end(tts.status === 200 ? audio : 'error');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => server.close(done)));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  const { app, call, credits, uses } = await setup(
    t,
    { VIDEO_TTS_MODEL: 'fixture-tts', VIDEO_TTS_BASE_URL: base, VIDEO_TTS_API_KEY: 'fixture' },
    (url, init) => {
      if (!String(url).startsWith(base)) throw Error('Unexpected host');
      return fetch(url, init);
    },
  );
  const scenes = [
    { script: '첫 장면 대본', duration: 1, background: '#224466' },
    { script: '둘째 장면 대본', duration: 1, background: '#446622' },
  ];
  const project = { requestId: randomUUID(), title: '내레이션', voice: 'nova', scenes };
  const id = (await call('/api/videos/scenes', project)).data.id;
  const render = async (version) => {
    const r = await call('/api/videos/scenes/' + id + '/render', { version, requestId: randomUUID() });
    assert.equal(r.status, 202, JSON.stringify(r.data));
    await app.runVideoQueue();
    return app.db.prepare('SELECT status,error FROM video_scene_jobs WHERE version=?').get(version);
  };
  const quote = async () => (await call('/api/videos/scenes/quote', { projectId: id })).data;
  assert.deepEqual([(await quote()).render, (await quote()).voice], [5, 5]);
  const first = await render(1);
  assert.equal(first.status, 'done', first.error);
  assert.equal(tts.calls, 2);
  assert.deepEqual(uses(), [
    { action: '영상 렌더', cost: 5, state: 'done' },
    { action: '영상 내레이션', cost: 5, state: 'done' },
  ]);
  const start = credits();
  const edit = async (version, script) =>
    (await call('/api/videos/scenes/' + id, { ...project, version, scenes: [scenes[0], { ...scenes[1], script }] }, 'PUT')).data;
  // 101 characters is two units of the per-scene voice charge.
  await edit(1, '가'.repeat(101));
  assert.deepEqual([(await quote()).render, (await quote()).voice], [5, 2]);
  const second = await render(2);
  assert.equal(second.status, 'done', second.error);
  assert.equal(tts.calls, 3);
  assert.equal(credits(), start - 7);
  await edit(2, '실패할 대본');
  tts.status = 500;
  const third = await render(3);
  assert.equal(third.status, 'failed');
  assert.equal(credits(), start - 7);
  assert.deepEqual(
    uses().slice(-2).map((u) => [u.action, u.state]),
    [
      ['영상 렌더', 'refunded'],
      ['영상 내레이션', 'refunded'],
    ],
  );
});
