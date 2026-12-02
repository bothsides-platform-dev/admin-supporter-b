import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { initLibrary } from '../server/library.js';
import { initPersonas } from '../server/personas.js';
import { planScenes } from '../server/video-plans.js';
import { handleVideos, initVideos, runVideoQueue } from '../server/videos.js';
import { editionRoute, initEditions } from '../server/creative-editions.js';

const exec = promisify(execFile);
const installed = ['ffmpeg', 'ffprobe', 'rsvg-convert'].every(
  (x) =>
    spawnSync(x, [x === 'rsvg-convert' ? '--version' : '-version'], { stdio: 'ignore' }).status === 0,
);
const path = '/api/videos/scenes';
async function setup(t, beforeInit) {
  const dataDir = await mkdtemp(join(tmpdir(), 'script-video-'));
  await mkdir(join(dataDir, 'media'));
  const db = new DatabaseSync(':memory:');
  db.exec(
    "PRAGMA foreign_keys=ON;CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES('a'),('b')",
  );
  beforeInit?.(db);
  initLibrary(db);
  initVideos(db);
  const env = {};
  t.after(async () => {
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const route = async (endpoint, method = 'GET', body = {}, workspaceId = 'a', role = 'owner') => {
    let out;
    assert.equal(
      await handleVideos({
        db,
        dataDir,
        env,
        pathname: endpoint,
        method,
        body,
        workspaceId,
        role,
        send: (status, data) => {
          out = { status, data };
        },
      }),
      true,
    );
    return out;
  };
  const ctx = { db, dataDir, env, request: fetch };
  return { route, ctx };
}
const doc = () => ({
  requestId: randomUUID(),
  title: '장면 원고',
  voice: 'nova',
  scenes: [
    {
      script: '음성 검증',
      text: '한글 화면',
      duration: 1.2,
      speechAt: 0.2,
      textAt: 0.3,
      textEnd: 0.95,
      background: '#ff0000',
    },
    { script: '음성 검증', text: '결론', duration: 1, background: '#0000ff' },
  ],
});
async function speech(t, ctx) {
  const voice = join(ctx.dataDir, 'sample.mp3');
  await exec('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=0.45',
    '-c:a',
    'libmp3lame',
    voice,
  ]);
  const audio = await readFile(voice),
    fixture = { calls: [], status: 200 };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    fixture.calls.push({
      path: req.url,
      key: req.headers['idempotency-key'],
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res.writeHead(fixture.status, { 'Content-Type': 'audio/mpeg' });
    res.end(fixture.status === 200 ? audio : 'error');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => server.close(done)));
  Object.assign(ctx.env, {
    VIDEO_TTS_MODEL: 'fixture-tts',
    VIDEO_TTS_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
    VIDEO_TTS_API_KEY: 'local-fixture',
  });
  return fixture;
}
test('scene drafts isolate workspace images and versions, validate limits and save without requesting TTS', async (t) => {
  const { route, ctx } = await setup(t);
  const input = doc();
  const created = await route(path, 'POST', input);
  assert.equal(created.status, 201);
  assert.equal((await route(path, 'POST', input)).data.id, created.data.id);
  const url = path + '/' + created.data.id;
  await assert.rejects(route(url, 'GET', {}, 'b'), { status: 404 });
  await assert.rejects(
    route(path, 'POST', {
      ...input,
      requestId: randomUUID(),
      scenes: [{ duration: 1, imageId: 'missing' }],
    }),
    { status: 404 },
  );
  await assert.rejects(route(url, 'PUT', { ...input, version: 1 }, 'a', 'client'), { status: 403 });
  await assert.rejects(
    route(url, 'PUT', { ...input, version: 1, scenes: [{ duration: 5, text: '문구', textAt: 7 }] }),
    { status: 400 },
  );
  const saved = await route(url, 'PUT', { ...input, version: 1, title: '다음 버전' });
  assert.equal(saved.data.version, 2);
  await assert.rejects(route(url, 'PUT', { ...input, version: 1, title: '오래된 버전' }), {
    status: 409,
  });
  await assert.rejects(route(url + '/render', 'POST', { version: 2, requestId: randomUUID() }), {
    status: 503,
  });
  assert.equal(ctx.db.prepare('select count(*) n from video_speech_cache').get().n, 0);
});

test('scene projects keep planner language and exact phrases across reopening, legacy saves and language copies', async (t) => {
  const { route, ctx } = await setup(t, (db) => {
    db.exec(`CREATE TABLE video_projects(
      id TEXT PRIMARY KEY, workspace_id TEXT, request_id TEXT, title TEXT, voice TEXT, scenes TEXT,
      version INTEGER, updated TEXT, UNIQUE(workspace_id,request_id));
      INSERT INTO video_projects VALUES('legacy','a','original','이전 영상','none','[{"text":"화면"}]',2,'2025-01-01')`);
  });
  const legacy = (await route(path + '/legacy')).data;
  assert.equal(legacy.version, 2);
  assert.equal(legacy.phraseLanguage, undefined);
  assert.equal(legacy.requestedPhrases, undefined);
  // A rolled-back server still uses this positional INSERT against the upgraded database.
  ctx.db.prepare('INSERT INTO video_projects VALUES(?,?,?,?,?,?,1,?)').run(
    'after-rollback', 'a', 'old-server', '이전 서버에서 저장', 'none', '[]', '2026-12-02',
  );
  assert.equal((await route(path + '/after-rollback')).data.title, '이전 서버에서 저장');
  initPersonas(ctx.db);
  ctx.db.prepare("INSERT INTO voice_settings(workspace_id,locales,terms,version,rules) VALUES('a','[]','[]',1,?)")
    .run(JSON.stringify({ nouns: [{ official: 'A'.repeat(100), wrong: ['Z'] }] }));
  const plan = await planScenes({
    ...ctx, workspaceId: 'a',
    body: {
      kind: 'prompt', source: '매장 소식', language: '영어', type: 'store', narration: false,
      cta: { enabled: true, text: 'Z'.repeat(70) }, required: [{ at: 'first', text: 'Open today' }],
    },
    generate: async () => JSON.stringify({ title: 'Opening week', scenes: [{ text: 'Visit our store' }] }),
  });
  const { phraseLanguage, requestedPhrases } = plan;
  assert.equal(requestedPhrases.at(-1).text.length, 7000);
  assert.equal(plan.unplacedPhrases[0].text, requestedPhrases.at(-1).text);
  const input = { requestId: randomUUID(), title: plan.title, voice: 'none', scenes: plan.scenes };
  const created = (await route(path, 'POST', { ...plan, ...input })).data;
  const endpoint = path + '/' + created.id;
  assert.equal(created.unplacedPhrases, undefined);
  assert.equal(created.phraseLanguage, phraseLanguage);
  assert.deepEqual(created.requestedPhrases, requestedPhrases);
  assert.deepEqual((await route(endpoint)).data, created);
  assert.deepEqual((await route(path, 'POST', { ...input, phraseLanguage: '일본어' })).data, created);
  assert.equal((await route(endpoint, 'PUT', { ...input, phraseLanguage, requestedPhrases, version: 1 })).data.version, 1);

  const edited = (await route(endpoint, 'PUT', { ...input, title: '새 제목', version: 1 })).data;
  assert.equal(edited.version, 2);
  assert.equal(edited.phraseLanguage, '영어');
  assert.deepEqual(edited.requestedPhrases, requestedPhrases);
  assert.deepEqual((await route(path, 'POST', input)).data, edited);
  assert.deepEqual((await route(endpoint, 'PUT', { ...input, title: '새 제목', version: 1 })).data, edited);
  await assert.rejects(route(endpoint, 'PUT', { ...edited, version: 1, requestedPhrases: [] }), { status: 409 });
  ctx.db.exec(`CREATE TEMP TRIGGER reject_phrase_update BEFORE UPDATE ON video_project_phrase_requirements
    BEGIN SELECT RAISE(ABORT, 'phrase write failed'); END`);
  await assert.rejects(
    route(endpoint, 'PUT', { ...edited, title: '저장 중 오류', requestedPhrases: [] }),
    /phrase write failed/,
  );
  assert.deepEqual((await route(endpoint)).data, edited);
  ctx.db.exec('DROP TRIGGER reject_phrase_update');
  initEditions(ctx.db);
  let copy;
  editionRoute({
    ...ctx, user: {}, workspaceId: 'a', method: 'POST', pathname: '/api/creative-editions/scenes/' + edited.id,
    body: { language: 'ja', revision: 2 }, send: (_status, data) => { copy = data; },
  });
  const copied = (await route(path + '/' + copy.id)).data;
  assert.equal(copied.phraseLanguage, '영어');
  assert.deepEqual(copied.requestedPhrases, requestedPhrases);

  const quote = () => route(path + '/quote', 'POST', { projectId: created.id });
  const before = await quote();
  const cleared = (await route(endpoint, 'PUT', { ...edited, requestedPhrases: [] })).data;
  assert.equal(cleared.version, 3);
  assert.equal(cleared.phraseLanguage, '영어');
  assert.equal(cleared.requestedPhrases, undefined);
  assert.deepEqual(await quote(), before);
  await assert.rejects(route(endpoint, 'PUT', {
    ...cleared, requestedPhrases: [{ text: '브랜드 기본', at: 'cover', source: 'brand' }],
  }), { status: 400 });
});

test(
  'two timed scenes render actual images, Korean on-screen overlays and a preset voice with one billable request',
  { skip: !installed },
  async (t) => {
    const { route, ctx } = await setup(t),
      api = await speech(t, ctx);
    const id = randomUUID(),
      photo = join(ctx.dataDir, 'media', id);
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=red:s=120x120',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2',
      photo,
    ]);
    ctx.db
      .prepare(
        "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,'a','실제.png','image/png',100,'now')",
      )
      .run(id);
    const input = doc();
    input.scenes[0].imageId = id;
    const project = (await route(path, 'POST', input)).data;
    const url = path + '/' + project.id + '/render',
      req = { version: 1, requestId: randomUUID() };
    const job = (await route(url, 'POST', req)).data;
    assert.deepEqual((await route(url, 'POST', req)).data, job);
    assert.deepEqual((await route(url, 'POST', { ...req, requestId: randomUUID() })).data, job);
    assert.deepEqual(await Promise.all([runVideoQueue(ctx), runVideoQueue(ctx)]), [true, false]);
    const record = (await route(path)).data.jobs[0];
    assert.equal(record.status, 'done', record.error);
    assert.equal(api.calls.length, 1);
    assert.deepEqual(api.calls[0].body, {
      model: 'fixture-tts',
      input: '음성 검증',
      voice: 'nova',
      response_format: 'mp3',
    });
    assert.equal(api.calls[0].path, '/v1/audio/speech');
    assert.deepEqual((await route(path, 'GET', {}, 'b')).data.jobs, []);
    const output = join(ctx.dataDir, 'media', record.resultId);
    const metadata = JSON.parse(
      (await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', output])).stdout,
    );
    assert.equal(metadata.streams[0].width, 1080);
    assert.equal(metadata.streams[0].height, 1920);
    assert.equal(metadata.streams[1].codec_name, 'aac');
    assert.ok(Math.abs(record.duration - 2.2) < 0.05);
    assert.equal(record.timings[1].start, 1.2);
    assert.ok(record.timings[0].speechDuration > 0.4);
    const pixel = async (t) =>
      (
        await exec(
          'ffmpeg',
          [
            '-v',
            'error',
            '-ss',
            String(t),
            '-i',
            output,
            '-an',
            '-vf',
            'format=rgb24,crop=1:1:100:1690',
            '-frames:v',
            '1',
            '-f',
            'rawvideo',
            '-',
          ],
          { encoding: 'buffer' },
        )
      ).stdout;
    const before = await pixel(0.1),
      caption = await pixel(0.5),
      after = await pixel(1.05);
    assert.ok(before[0] > 220 && after[0] > 220 && caption[0] < 100);
    const audio = (
      await exec(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          '0.3',
          '-i',
          output,
          '-t',
          '0.2',
          '-vn',
          '-ar',
          '8000',
          '-ac',
          '1',
          '-f',
          's16le',
          '-',
        ],
        { encoding: 'buffer' },
      )
    ).stdout;
    assert.ok(
      Array.from({ length: audio.length / 2 }, (_, i) => Math.abs(audio.readInt16LE(i * 2))).some(
        (x) => x > 500,
      ),
    );
    assert.deepEqual(await readdir(join(ctx.dataDir, 'scene-renders')), []);
  },
);
test(
  'uncertain speech delivery is held for an explicit reissue, while successful audio survives later renders',
  { skip: !installed },
  async (t) => {
    const { route, ctx } = await setup(t),
      api = await speech(t, ctx);
    const input = doc();
    input.scenes = input.scenes.slice(0, 1);
    input.scenes[0].text = '';
    const p = (await route(path, 'POST', input)).data,
      base = path + '/' + p.id;
    const job = (await route(base + '/render', 'POST', { version: 1, requestId: randomUUID() })).data;
    api.status = 502;
    await runVideoQueue(ctx);
    const failed = (await route(path)).data.jobs[0];
    assert.equal(failed.status, 'failed');
    assert.equal(failed.uncertain, 1);
    const retry = path + '/jobs/' + job.id + '/retry';
    await assert.rejects(route(retry, 'POST'), { status: 409 });
    assert.equal(api.calls.length, 1);
    await assert.rejects(route(retry, 'POST', { allowNewSpeech: true }, 'b'), { status: 404 });
    await route(retry, 'POST', { allowNewSpeech: true });
    api.status = 200;
    await runVideoQueue(ctx);
    assert.equal((await route(path)).data.jobs[0].status, 'done');
    assert.equal(api.calls.length, 2);
    await route(base, 'PUT', { ...input, version: 1, title: '변경된 제목' });
    await route(base + '/render', 'POST', { version: 2, requestId: randomUUID() });
    await runVideoQueue(ctx);
    assert.equal(api.calls.length, 2);
    assert.equal((await route(path)).data.jobs[0].status, 'done');
  },
);
