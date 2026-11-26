import { checkSlideOrigin, markSlideOrigin, creativePolicy } from './creative-reviews.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, mkdtemp, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail } from './common.js';
import { storeMedia } from './library.js';

const heights = new Set([1080, 1350, 1440, 1920]);
const active = new WeakMap();
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// An original, seamless eight-second chord progression. Only used when this soundtrack is selected.
function pianoLoop() {
  const rate = 24000,
    samples = rate * 8;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  const chords = [
    [60, 64, 67, 72],
    [57, 60, 64, 69],
    [53, 57, 60, 65],
    [55, 59, 62, 67],
  ];
  const sequence = [0, 1, 2, 1, 3, 2, 1, 2];
  for (let beat = 0; beat < 32; beat++) {
    const frequency = 440 * 2 ** ((chords[Math.floor(beat / 8)][sequence[beat % 8]] - 69) / 12);
    for (let i = 0; i < rate * 0.8; i++) {
      const t = i / rate,
        phase = 2 * Math.PI * frequency * t;
      const envelope = Math.min(1, t / 0.012, (0.8 - t) / 0.05) * Math.exp(-5 * t);
      const sound = (Math.sin(phase) + 0.25 * Math.sin(phase * 2)) * envelope;
      const offset = 44 + 2 * (((beat * rate) / 4 + i) % samples);
      wav.writeInt16LE(Math.round(wav.readInt16LE(offset) + sound * 4400), offset);
    }
  }
  return wav;
}

function encode(dir, args) {
  return new Promise((resolve, reject) => {
    const command = spawn('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], {
      cwd: dir,
      stdio: 'ignore',
    });
    const timeout = setTimeout(() => command.kill('SIGKILL'), 5 * 60000);
    command.on('error', (err) => {
      clearTimeout(timeout);
      reject(
        Object.assign(
          new Error(
            err.code === 'ENOENT' ? '서버에 FFmpeg를 설치해 주세요.' : 'FFmpeg를 시작할 수 없습니다.',
          ),
          { status: 503 },
        ),
      );
    });
    command.on('close', (code, signal) => {
      clearTimeout(timeout);
      if (!code && !signal) resolve();
      else
        reject(
          Object.assign(
            new Error(
              signal === 'SIGKILL'
                ? '영상 생성 시간이 초과되었습니다. 장 수나 장 길이를 줄여 주세요.'
                : '이미지나 오디오를 읽을 수 없습니다. 파일을 확인해 주세요.',
            ),
            { status: 422 },
          ),
        );
    });
  });
}

async function readHeader(file) {
  const handle = await open(file);
  try {
    const buffer = Buffer.alloc(32);
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer;
  } finally {
    await handle.close();
  }
}

export async function carouselVideo(ctx) {
  const { db, workspaceId, dataDir, body } = ctx;
  const { pageIds, seconds, transition, soundtrack } = body;
  if (
    !Array.isArray(pageIds) ||
    pageIds.length < 1 ||
    pageIds.length > 20 ||
    pageIds.some((id) => typeof id !== 'string')
  )
    fail(400, '슬라이드 PNG를 1~20장 선택하세요.');
  if (
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 8 ||
    !['cut', 'fade'].includes(transition) ||
    !['piano', 'file', 'none'].includes(soundtrack)
  )
    fail(400, '장 길이, 장 넘김, 배경 음악 설정을 확인하세요.');
  if (typeof body.title !== 'string' || body.title.length > 120 || !body.title.trim())
    fail(400, '영상 제목을 입력하세요.');
  if (soundtrack === 'file' && typeof body.audioId !== 'string')
    fail(400, 'MP3 또는 WAV 파일을 선택하세요.');
  if (body.deckId || creativePolicy(ctx).mode !== 'off') {
    const deck = checkSlideOrigin(ctx, body.deckId ?? '', body.revision, null);
    if (deck.slides.length !== pageIds.length) fail(409, '저장한 카드뉴스의 모든 장을 선택하세요.');
    const refs = db.prepare(
      "SELECT slide FROM creative_media_origins WHERE workspace_id=? AND deck_id=? AND revision=? AND layout='base' AND media_id=?",
    );
    if (pageIds.some((id, i) => refs.get(workspaceId, body.deckId, body.revision, id)?.slide !== i))
      fail(409, '저장한 카드뉴스의 장을 다시 렌더하세요.');
  }
  if ((active.get(db) || 0) >= 2)
    fail(429, '다른 슬라이드 영상을 만드는 중입니다. 잠시 후 다시 시도해 주세요.');
  active.set(db, (active.get(db) || 0) + 1);
  let dir;
  try {
    const staging = join(dataDir, 'carousel-exports');
    await mkdir(staging, { recursive: true, mode: 0o700 });
    for (const entry of await readdir(staging, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^render-[A-Za-z0-9]{6}$/u.test(entry.name)) continue;
      const path = join(staging, entry.name);
      const info = await stat(path).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (info && Date.now() - info.mtimeMs > 24 * 3600000)
        await rm(path, { recursive: true, force: true });
    }
    dir = await mkdtemp(join(staging, 'render-'));
    const lookup = db.prepare('SELECT id,mime,size FROM media WHERE workspace_id=? AND id=?');
    async function stage(id, name, types, max) {
      const item = lookup.get(workspaceId, id);
      if (!item) fail(404, '이 워크스페이스에서 필요한 미디어를 찾지 못했습니다.');
      if (!types.includes(item.mime) || item.size > max)
        fail(400, '미디어 형식 또는 크기를 확인하세요.');
      const to = join(dir, name);
      try {
        await link(join(dataDir, 'media', item.id), to);
      } catch (err) {
        if (err.code === 'ENOENT') fail(404, '원본 미디어를 찾지 못했습니다.');
        throw err;
      }
      return { mime: item.mime, header: await readHeader(to) };
    }
    let height;
    for (const [i, id] of pageIds.entries()) {
      const { header } = await stage(
        id,
        'slide-' + String(i).padStart(2, '0') + '.png',
        ['image/png'],
        10 * 1024 ** 2,
      );
      const h = header.readUInt32BE(20);
      if (
        !header.subarray(0, 8).equals(signature) ||
        header.toString('ascii', 12, 16) !== 'IHDR' ||
        header.readUInt32BE(16) !== 1080 ||
        !heights.has(h) ||
        (height && h !== height)
      )
        fail(400, '같은 크기의 카드뉴스 PNG를 사용하세요.');
      height = h;
    }
    const duration = pageIds.length * seconds;
    const args = [
      '-filter_complex_threads',
      '2',
      '-protocol_whitelist',
      'file',
      '-framerate',
      '1/' + seconds,
      '-f',
      'image2',
      '-c:v',
      'png',
      '-i',
      'slide-%02d.png',
    ];
    if (soundtrack !== 'none') {
      let format = 'wav';
      if (soundtrack === 'piano') await writeFile(join(dir, 'music'), pianoLoop());
      else {
        const { mime, header } = await stage(
          body.audioId,
          'music',
          ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave'],
          50 * 1024 ** 2,
        );
        format = mime === 'audio/mpeg' ? 'mp3' : 'wav';
        if (
          format === 'wav' &&
          (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE')
        )
          fail(400, 'WAV 오디오 파일을 확인하세요.');
      }
      args.push('-protocol_whitelist', 'file', '-stream_loop', '-1', '-f', format, '-i', 'music');
    }
    const fades = [];
    if (transition === 'fade') {
      const length = 0.24;
      for (let i = 1; i < pageIds.length; i++) {
        const t = i * seconds;
        for (const [direction, start, end] of [
          ['out', t - length, t],
          ['in', t, t + length],
        ]) {
          fades.push(
            'fade=t=' +
              direction +
              ':st=' +
              start +
              ':d=' +
              length +
              ":enable='between(t," +
              start +
              ',' +
              end +
              ")'",
          );
        }
      }
    }
    const backdrop =
      height < 1920
        ? '[0:v]split[fg][bg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=22:2[blur];[blur][fg]overlay=(W-w)/2:(H-h)/2,'
        : '[0:v]';
    const graph = backdrop + ['setsar=1', 'fps=24', 'format=yuv420p', ...fades].join(',') + '[out]';
    args.push(
      '-filter_complex',
      graph,
      '-map',
      '[out]',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-preset',
      'veryfast',
      '-tune',
      'stillimage',
      '-crf',
      '21',
    );
    if (soundtrack !== 'none')
      args.push(
        '-map',
        '1:a:0',
        '-af',
        'afade=t=out:st=' + (duration - 0.4) + ':d=0.4',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '48000',
      );
    args.push('-t', String(duration), '-movflags', '+faststart', 'video.mp4');
    await encode(dir, args);
    const path = join(dir, 'video.mp4'),
      hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return await storeMedia(ctx, createReadStream(path), {
      name: body.title.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_') + '.mp4',
      folder: '카드뉴스',
      mime: 'video/mp4',
      contentHash: body.deckId ? undefined : hash.digest('hex'),
      onStored(media) {
        ctx.db.prepare('INSERT INTO carousel_video_results VALUES(?)').run(media.id);
        if (body.deckId) markSlideOrigin(ctx, media, body.deckId, body.revision, null);
      },
    });
  } finally {
    active.set(db, active.get(db) - 1);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
