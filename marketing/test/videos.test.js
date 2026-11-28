import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { initLibrary } from '../server/library.js';
import { initPersonas } from '../server/personas.js';
import { clipSubtitles, handleVideos, initVideos, runVideoQueue } from '../server/videos.js';

const exec = promisify(execFile);
const hasFfmpeg = ['ffmpeg', 'ffprobe'].every(
  (name) => spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0,
);

test('source-timed VTT imports clamp and rebase the selected cues', () => {
  const source =
    'WEBVTT\n\nfirst\n00:00.000 --> 00:02.000 align:start\n첫 자막\n\n00:02.500 --> 00:04.000\n다음 자막\n\n00:05.000 --> 00:09.000\n밖의 자막\n';
  assert.equal(
    clipSubtitles(source, 1, 3),
    '1\n00:00:00,000 --> 00:00:01,000\n첫 자막\n\n2\n00:00:01,500 --> 00:00:02,000\n다음 자막\n',
  );
  assert.equal(
    clipSubtitles('1\r\n00:00:00,050 --> 00:00:00,400\r\n첫 줄', 0, 1),
    '1\n00:00:00,050 --> 00:00:00,400\n첫 줄\n',
  );
  assert.throws(() => clipSubtitles(source, 15, 16), /선택한 구간/);
  assert.throws(() => clipSubtitles('1\n00:01.000 --> 00:00.500\n역전', 0, 1), /구간/);
  assert.throws(() => clipSubtitles('hello', 0, 1), /형식/);
});

async function fixture(t, env = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'workspace-video-'));
  const db = new DatabaseSync(join(dataDir, 'test.sqlite'));
  await mkdir(join(dataDir, 'media'));
  t.after(async () => {
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('studio'),('other')",
  );
  initLibrary(db);
  initPersonas(db);
  initVideos(db);
  const source = randomUUID();
  db.prepare(
    "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,'studio','source.mp4','video/mp4',10,'2026-11-20')",
  ).run(source);
  const body = {
    requestId: randomUUID(),
    title: '인터뷰',
    sourceId: source,
    start: 0.5,
    end: 1.5,
    aspect: '9:16',
    fit: 'contain',
    subtitleTime: 'source',
    subtitles: '1\n00:00:00,500 --> 00:00:01,500\n클립 자막',
  };
  const route = async (pathname, method = 'GET', payload = {}, workspaceId = 'studio') => {
    let result;
    assert.equal(
      await handleVideos({
        pathname,
        method,
        body: payload,
        db,
        dataDir,
        workspaceId,
        env,
        send: (status, data) => {
          result = { status, data };
        },
      }),
      true,
    );
    return result;
  };
  return { db, dataDir, source, body, route };
}

test('video jobs isolate sources, deduplicate submissions, and reject invalid settings', async (t) => {
  const { route, body } = await fixture(t);
  await assert.rejects(route('/api/videos', 'POST', body, 'other'), { status: 404 });
  await assert.rejects(route('/api/videos', 'POST', { ...body, end: 200 }), { status: 400 });
  await assert.rejects(route('/api/videos', 'POST', { ...body, aspect: '3:8' }), { status: 400 });
  const first = await route('/api/videos', 'POST', body);
  assert.deepEqual(await route('/api/videos', 'POST', body), first);
  assert.equal((await route('/api/videos')).data.clips.length, 1);
  assert.deepEqual((await route('/api/videos', 'GET', {}, 'other')).data.clips, []);
  await assert.rejects(route('/api/videos/' + first.data.id + '/retry', 'POST', {}, 'other'), {
    status: 404,
  });
});

test(
  'FFmpeg renders a trimmed portrait MP4 with source audio and selectable subtitles',
  { skip: !hasFfmpeg },
  async (t) => {
    const { route, body, db, dataDir, source } = await fixture(t);
    const origin = join(dataDir, 'media', source);
    await exec('ffmpeg', [
      '-hide_banner',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=320x180:r=30',
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:r=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      '-f',
      'mp4',
      origin,
    ]);
    const {
      data: { id },
    } = await route('/api/videos', 'POST', body);
    const abandoned = randomUUID();
    db.prepare("UPDATE video_clips SET status='running',lease_until=1,attempt_id=? WHERE id=?").run(
      abandoned,
      id,
    );
    await writeFile(join(dataDir, 'media', abandoned), 'interrupted output');
    const [one, two] = await Promise.all([
      runVideoQueue({ db, dataDir }),
      runVideoQueue({ db, dataDir }),
    ]);
    assert.deepEqual([one, two], [true, false]);
    const [clip] = (await route('/api/videos')).data.clips;
    assert.equal(clip.status, 'done', clip.error);
    assert.equal(clip.progress, 100);
    assert.deepEqual(new Set(await readdir(join(dataDir, 'media'))), new Set([source, clip.resultId]));
    const media = db.prepare('SELECT * FROM media WHERE id=?').get(clip.resultId);
    assert.equal(media.workspace_id, 'studio');
    assert.equal(media.mime, 'video/mp4');
    assert.equal(media.name, '인터뷰.mp4');
    const result = join(dataDir, 'media', clip.resultId);
    const { stdout } = await exec('ffprobe', [
      '-v',
      'error',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      result,
    ]);
    const info = JSON.parse(stdout),
      video = info.streams.find((s) => s.codec_type === 'video');
    assert.equal(video.codec_name, 'h264');
    assert.equal(video.width, 1080);
    assert.equal(video.height, 1920);
    assert.ok(Math.abs(Number(info.format.duration) - 1) <= 0.06);
    assert.ok(info.streams.some((s) => s.codec_name === 'aac'));
    assert.ok(info.streams.some((s) => s.codec_name === 'mov_text'));
    const { stdout: captions } = await exec('ffmpeg', [
      '-v',
      'error',
      '-i',
      result,
      '-map',
      '0:s:0',
      '-f',
      'srt',
      '-',
    ]);
    assert.match(captions, /00:00:00,000 --> 00:00:01,000/);
    assert.match(captions, /클립 자막/);
    db.prepare('DELETE FROM media WHERE id=?').run(clip.resultId);
    assert.equal((await route('/api/videos')).data.clips[0].resultId, null);
  },
);

test('a failed job can be retried and leaves no partial media', { skip: !hasFfmpeg }, async (t) => {
  const { route, body, db, dataDir, source } = await fixture(t);
  const {
    data: { id },
  } = await route('/api/videos', 'POST', { ...body, fit: 'cover', aspect: '1:1', subtitles: '' });
  await writeFile(join(dataDir, 'media', source), 'not a video');
  await runVideoQueue({ db, dataDir });
  assert.equal((await route('/api/videos')).data.clips[0].status, 'failed');
  assert.deepEqual(await readdir(join(dataDir, 'media')), [source]);
  await exec('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=blue:size=96x64',
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-f',
    'mp4',
    join(dataDir, 'media', source),
  ]);
  await route('/api/videos/' + id + '/retry', 'POST');
  await runVideoQueue({ db, dataDir });
  const job = (await route('/api/videos')).data.clips[0];
  assert.equal(job.status, 'done', job.error);
  assert.equal(db.prepare("SELECT count(*) AS n FROM media WHERE folder='숏폼 클립'").get().n, 1);
});

const timedText =
  '1\n00:00:00,100 --> 00:00:00,900\n처음 말\n\n2\n00:00:01,300 --> 00:00:02,700\n무음 속 자막\n\n3\n00:00:03,300 --> 00:00:04,600\n마지막 말\n';
async function speechVideo(dataDir, source, embedded) {
  const path = join(dataDir, 'media', source),
    args = [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=144x90:r=30',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='if(between(t,1,3),0,0.4*sin(2*PI*440*t))':s=48000:d=5",
    ];
  if (embedded) {
    const srt = join(dataDir, 'embedded.srt');
    await writeFile(srt, timedText);
    args.push('-i', srt, '-map', '0:v', '-map', '1:a', '-map', '2:s', '-c:s', 'mov_text');
  }
  await exec('ffmpeg', [...args, '-t', '5', '-c:v', 'libx264', '-c:a', 'aac', '-f', 'mp4', path]);
}
async function providers(t) {
  const calls = [];
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    calls.push({ path: req.url, body: bytes, auth: req.headers.authorization });
    if (req.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(timedText);
    } else if (req.url === '/v1/chat/completions') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify([
                  {
                    first: 0,
                    last: 2,
                    title: '대화의 결론',
                    reason: '앞뒤 발화가 이어집니다.',
                    score: 90,
                  },
                  { first: 0, last: 2, title: '중복', reason: '중복', score: 67 },
                  { first: 0, last: 1000, title: '없는 구간', reason: '범위 오류', score: 99 },
                ]),
              },
            },
          ],
        }),
      );
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => new Promise((done) => api.close(done)));
  return {
    calls,
    env: {
      AI_API_KEY: 'chat-fixture',
      AI_MODEL: 'local-model',
      AI_BASE_URL: 'http://127.0.0.1:' + api.address().port + '/v1',
    },
  };
}
test(
  'embedded speech captions yield editable AI candidates, then silence is cut from real picture, audio and subtitle timings',
  { skip: !hasFfmpeg },
  async (t) => {
    const { env, calls } = await providers(t);
    const { route, body, db, dataDir, source } = await fixture(t, env);
    await speechVideo(dataDir, source, true);
    const request = { sourceId: source, requestId: randomUUID() };
    await assert.rejects(route('/api/videos/analyses', 'POST', request, 'other'), { status: 404 });
    const queued = await route('/api/videos/analyses', 'POST', request);
    assert.deepEqual(queued, await route('/api/videos/analyses', 'POST', request));
    const worker = { env, db, dataDir, request: fetch };
    assert.deepEqual(await Promise.all([runVideoQueue(worker), runVideoQueue(worker)]), [true, false]);
    const a = (await route('/api/videos')).data.analyses[0];
    assert.equal(a.status, 'done', a.error);
    assert.equal(a.transcriptSource, 'embedded');
    assert.equal(a.candidates.length, 1);
    assert.deepEqual([a.candidates[0].start, a.candidates[0].end], [0.1, 4.6]);
    assert.equal(calls.length, 1);
    assert.match(calls[0].body.toString(), /마지막 말/);
    assert.deepEqual((await route('/api/videos', 'GET', {}, 'other')).data.analyses, []);
    await assert.rejects(route('/api/videos', 'POST', { ...body, analysisId: 'another-analysis' }), {
      status: 404,
    });
    await route('/api/videos', 'POST', {
      ...body,
      analysisId: a.id,
      start: 0.2,
      end: 4.7,
      title: '편집한 클립',
      removeSilence: true,
      aspect: '1:1',
    });
    await runVideoQueue(worker);
    const job = (await route('/api/videos')).data.clips[0];
    assert.equal(job.status, 'done', job.error);
    assert.ok(job.outputDuration > 2.5 && job.outputDuration < 2.8, String(job.outputDuration));
    const output = join(dataDir, 'media', job.resultId);
    const { stdout: captions } = await exec('ffmpeg', [
      '-v',
      'error',
      '-i',
      output,
      '-map',
      '0:s:0',
      '-f',
      'srt',
      '-',
    ]);
    assert.match(captions, /처음 말/);
    assert.match(captions, /마지막 말/);
    assert.doesNotMatch(captions, /무음 속 자막/);
    const shifted = captions.match(/00:00:01,(\d+) --> 00:00:02,(\d+)\n마지막 말/);
    assert.ok(shifted, captions);
    assert.ok(Number(shifted[1]) >= 170 && Number(shifted[1]) <= 350, captions);
    const { stderr } = await exec('ffmpeg', [
      '-hide_banner',
      '-nostats',
      '-i',
      output,
      '-vn',
      '-af',
      'silencedetect=noise=-38dB:d=0.3',
      '-f',
      'null',
      '-',
    ]);
    assert.doesNotMatch(stderr, /silence_start/);
  },
);
test(
  'analysis prefers supplied VTT, retries with configured transcription and uploads a real audio extract once',
  { skip: !hasFfmpeg },
  async (t) => {
    const { env, calls } = await providers(t);
    const { route, db, dataDir, source } = await fixture(t, env);
    await speechVideo(dataDir, source, false);
    const worker = { env, db, dataDir, request: fetch };
    const {
      data: { id },
    } = await route('/api/videos/analyses', 'POST', { sourceId: source, requestId: randomUUID() });
    await runVideoQueue(worker);
    let result = (await route('/api/videos')).data.analyses.find((a) => a.id === id);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /SRT/);
    assert.equal(calls.length, 0);
    env.VIDEO_TRANSCRIPTION_MODEL = 'whisper-1';
    // Brand names are sent as a spelling hint, and a listed wrong spelling is corrected in subtitles.
    db.prepare(
      "INSERT INTO voice_settings(workspace_id,locales,terms,version,rules) VALUES('studio','[]','[]',1,?)",
    ).run(
      JSON.stringify({
        nouns: [{ official: '처음 발화', wrong: ['처음 말'], note: '', languages: [] }],
        confusables: [{ names: [{ name: '마지막 말', note: '' }, { name: '마지막 날', note: '' }] }],
        company: { homepage: '', intro: '' },
      }),
    );
    await route('/api/videos/analyses/' + id + '/retry', 'POST');
    await runVideoQueue(worker);
    result = (await route('/api/videos')).data.analyses.find((a) => a.id === id);
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.transcriptSource, 'transcribed');
    assert.deepEqual(
      calls.map((c) => c.path),
      ['/v1/audio/transcriptions', '/v1/chat/completions'],
    );
    assert.ok(
      calls[0].body.includes(Buffer.from('name="response_format"')) &&
        calls[0].body.includes(Buffer.from('audio.mp3')),
    );
    assert.ok(calls[0].body.length > 10000);
    assert.match(calls[0].body.toString(), /name="prompt"\r\n\r\n처음 발화, 마지막 말, 마지막 날\r\n/);
    const transcript = db.prepare('SELECT transcript FROM video_analyses WHERE id=?').get(id).transcript;
    assert.match(transcript, /처음 발화/);
    assert.doesNotMatch(transcript, /처음 말/);
    assert.match(calls[1].body.toString(), /처음 발화/);
    const other = await route('/api/videos/analyses', 'POST', {
      sourceId: source,
      requestId: randomUUID(),
      subtitles:
        'WEBVTT\n\n00:00.100 --> 00:00.900\n파일 하나\n\n00:01.300 --> 00:02.700\n파일 둘\n\n00:03.300 --> 00:04.600\n파일 셋',
    });
    await runVideoQueue(worker);
    result = (await route('/api/videos')).data.analyses.find((a) => a.id === other.data.id);
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.transcriptSource, 'file');
    assert.equal(calls.length, 3);
    assert.match(calls[2].body.toString(), /파일 셋/);
  },
);
