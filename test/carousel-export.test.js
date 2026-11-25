import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { carouselVideo } from '../server/carousel-export.js';
import { handleCarousels } from '../server/carousels.js';
import { initLibrary } from '../server/library.js';
import { channelPackage } from '../public/carousels.js';

const command = promisify(execFile);
const body = {
  pageIds: ['red', 'blue'],
  title: '장 넘어가기',
  seconds: 1,
  transition: 'fade',
  soundtrack: 'piano',
};
async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'carousel-test-'));
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('w'),('other');",
  );
  initLibrary(db);
  await mkdir(join(dataDir, 'media'));
  t.after(async () => {
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const insert = db.prepare(
    'INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,?,?,?,?)',
  );
  const put = async (id, mime, data, workspace = 'w') => {
    insert.run(id, workspace, id, mime, data.length, '2025-01-01');
    await writeFile(join(dataDir, 'media', id), data);
  };
  return { ctx: { db, dataDir, workspaceId: 'w', body }, put };
}

test('export rejects missing, foreign and malformed source files and cleans up staged files', async (t) => {
  const { ctx, put } = await setup(t);
  await put('red', 'image/png', Buffer.from('not a slide'), 'other');
  await assert.rejects(carouselVideo(ctx), { status: 404 });
  await put('bad', 'image/png', Buffer.from('bad'));
  await assert.rejects(carouselVideo({ ...ctx, body: { ...body, pageIds: ['bad'] } }), { status: 400 });
  await assert.rejects(carouselVideo({ ...ctx, body: { ...body, seconds: 200 } }), { status: 400 });
  assert.deepEqual(await readdir(join(ctx.dataDir, 'carousel-exports')), []);
});

test('the platform package contains the selected cover, ordered JPEGs, exact copy and a platform checklist', async () => {
  for (const channel of ['xiaohongshu', 'douyin']) {
    const first = Uint8Array.of(2, 8),
      second = Uint8Array.of(3, 7);
    const result = channelPackage(
      channel,
      [{ bytes: first }, { bytes: second }],
      { title: '春天', caption: '第一个文本', tags: '#春天', cover: 1, fit: false },
      'story',
    );
    const archive = Buffer.from(await result.arrayBuffer()),
      files = new Map();
    for (let i = 0; archive.readUInt32LE(i) === 0x04034b50; ) {
      const nameLen = archive.readUInt16LE(i + 26),
        length = archive.readUInt32LE(i + 18);
      const start = i + 30 + nameLen;
      files.set(archive.toString('utf8', i + 30, start), archive.subarray(start, start + length));
      i = start + length;
    }
    assert.deepEqual([...files.keys()], ['01.jpg', '02.jpg', 'cover.jpg', 'copy.txt', 'checklist.txt']);
    assert.deepEqual(files.get('cover.jpg'), Buffer.from(second));
    assert.match(files.get('copy.txt').toString(), /春天[\s\S]+第一个文本[\s\S]+#春天/u);
    assert.match(files.get('checklist.txt').toString(), new RegExp(channel + '.com'));
  }
});

test('channel AI uses only textual card material, validates response and exposes disabled AI', async () => {
  const request = {
    pathname: '/api/carousels/export-copy',
    method: 'POST',
    body: { channel: 'xiaohongshu', slides: [{ heading: '조명', body: '촬영' }] },
  };
  let result;
  const send = (status, data) => (result = { status, data });
  await handleCarousels({ ...request, send });
  assert.equal(result.status, 503);
  await handleCarousels({
    ...request,
    send,
    generate: async (prompt) => {
      assert.match(prompt, /小红书/);
      assert.match(prompt, /조명/);
      return JSON.stringify({ title: '灯光', caption: '拍摄', tags: '#摄影' });
    },
  });
  assert.deepEqual(result.data, { title: '灯光', caption: '拍摄', tags: '#摄影' });
  await handleCarousels({ ...request, send, generate: async () => '<invalid>' });
  assert.equal(result.status, 502);
});

const toolchain = ['ffmpeg', 'ffprobe'].every(
  (exe) => spawnSync(exe, ['-version'], { stdio: 'ignore' }).status === 0,
);
test(
  'FFmpeg renders ordered slides, fade and audible piano, loops a short uploaded WAV, and can export silently',
  { skip: !toolchain },
  async (t) => {
    const { ctx, put } = await setup(t);
    for (const color of ['red', 'blue']) {
      const { stdout } = await command(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=' + color + ':s=1080x1350',
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-c:v',
          'png',
          'pipe:1',
        ],
        { encoding: 'buffer' },
      );
      await put(color, 'image/png', stdout);
    }
    async function probe(video) {
      const file = join(ctx.dataDir, 'media', video.id);
      const probe = await command('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,width,height,duration',
        '-of',
        'json',
        file,
      ]);
      return { file, streams: JSON.parse(probe.stdout).streams };
    }
    const { file, streams } = await probe(await carouselVideo(ctx));
    assert.deepEqual(
      streams.map((s) => s.codec_name),
      ['h264', 'aac'],
    );
    assert.deepEqual([streams[0].width, streams[0].height], [1080, 1920]);
    for (const stream of streams)
      assert.ok(Math.abs(Number(stream.duration) - 2) < 0.06, JSON.stringify(streams));
    async function pixel(time) {
      const result = await command(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          String(time),
          '-i',
          file,
          '-vf',
          'scale=1:1',
          '-an',
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          'pipe:1',
        ],
        { encoding: 'buffer' },
      );
      return [...result.stdout];
    }
    const red = await pixel(0.25),
      dark = await pixel(1),
      blue = await pixel(1.5);
    assert.ok(red[0] > 190 && red[2] < 30, JSON.stringify(red));
    assert.ok(Math.max(...dark) < 40, JSON.stringify(dark));
    assert.ok(blue[2] > 190 && blue[0] < 30, JSON.stringify(blue));
    const { stdout: audio } = await command(
      'ffmpeg',
      ['-v', 'error', '-i', file, '-vn', '-t', '0.5', '-f', 's16le', 'pipe:1'],
      { encoding: 'buffer' },
    );
    assert.ok(audio.some((v) => v > 0));
    const music = join(ctx.dataDir, 'short.wav');
    await command('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=600:d=0.2', music]);
    await put('music', 'audio/wav', await readFile(music));
    const custom = await probe(
      await carouselVideo({
        ...ctx,
        body: { ...body, soundtrack: 'file', audioId: 'music', transition: 'cut' },
      }),
    );
    assert.equal(Number(custom.streams[1].duration), 2);
    const silent = await probe(
      await carouselVideo({ ...ctx, body: { ...body, pageIds: ['blue'], soundtrack: 'none' } }),
    );
    assert.deepEqual(
      silent.streams.map((s) => s.codec_name),
      ['h264'],
    );
    assert.equal(Number(silent.streams[0].duration), 1);
  },
);
