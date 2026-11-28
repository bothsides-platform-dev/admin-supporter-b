import { mediaNeedsPreview } from './creative-reviews.js';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { fail } from './common.js';
import { active, billingOrg } from './billing-store.js';

const execute = promisify(execFile);
const formats = {
  'image/png': 'png_pipe',
  'image/jpeg': 'jpeg_pipe',
  'image/webp': 'webp_pipe',
  'image/gif': 'gif',
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/webm': 'matroska',
};
let rendering = 0;
async function streamReview(ctx, id) {
  const child = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-threads',
      '1',
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      'mov',
      '-i',
      join(ctx.dataDir, 'media', id),
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-r',
      '15',
      '-threads',
      '1',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '32',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-movflags',
      'frag_keyframe+empty_moov',
      '-f',
      'mp4',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], timeout: 180000, killSignal: 'SIGKILL' },
  );
  const done = new Promise((resolve) => {
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
  const stop = () => child.kill('SIGKILL');
  ctx.res.once('close', stop);
  try {
    const { pipeline } = await import('node:stream/promises');
    ctx.res.setHeader('Content-Type', 'video/mp4');
    ctx.res.setHeader('Content-Disposition', 'inline');
    await pipeline(child.stdout, ctx.res, { end: false });
    if (!(await done)) fail(422, '검토용 영상을 만들 수 없습니다.');
    ctx.res.end();
  } finally {
    ctx.res.off('close', stop);
    stop();
  }
}
export async function billingPreview(ctx, id, force = false) {
  if (ctx.method !== 'GET') fail(405, 'GET 요청이 필요합니다.');
  const media = ctx.db
    .prepare('SELECT mime FROM media WHERE id=? AND workspace_id=?')
    .get(id, ctx.workspaceId);
  if (!media) fail(404, '파일을 찾을 수 없습니다.');
  const b = billingOrg(ctx),
    mode = active(b).mode;
  const restricted = mode === 'trial' || (mode === 'free' && b.trial_start);
  if (!force && !mediaNeedsPreview(ctx, id) && !restricted) {
    ctx.res.writeHead(307, {
      Location:
        (ctx.basePath || '') + '/api/media/' +
        encodeURIComponent(id) +
        '/file?workspace=' +
        encodeURIComponent(ctx.workspaceId),
    });
    ctx.res.end();
    return;
  }
  if (!formats[media.mime]) fail(415, '이 파일 형식은 체험 중에 미리보기를 제공하지 않습니다.');
  if (rendering >= 2) fail(429, '다른 미리보기를 만들고 있습니다. 잠시 후 다시 여세요.');
  rendering++;
  try {
    const movie = media.mime.startsWith('video/');
    if (movie && !restricted) {
      await streamReview(ctx, id);
      return;
    }
    const args = [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-filter_threads',
      '1',
      '-threads',
      '1',
      '-max_pixels',
      '40000000',
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      formats[media.mime],
      '-i',
      join(ctx.dataDir, 'media', id),
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-vf',
      "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-threads',
      '1',
    ];
    if (movie)
      args.push(
        '-t',
        '12',
        '-r',
        '15',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-crf',
        '32',
        '-movflags',
        'frag_keyframe+empty_moov',
        '-f',
        'mp4',
      );
    else args.push('-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '7', '-f', 'image2pipe');
    const { stdout } = await execute('ffmpeg', [...args, 'pipe:1'], {
      encoding: 'buffer',
      maxBuffer: 4 * 1024 ** 2,
      timeout: 20000,
      killSignal: 'SIGKILL',
    });
    if (!stdout.length) fail(422, '파일 미리보기를 만들 수 없습니다.');
    ctx.res.writeHead(200, {
      'Content-Type': movie ? 'video/mp4' : 'image/jpeg',
      'Content-Disposition': 'inline',
      'Content-Length': stdout.length,
    });
    ctx.res.end(stdout);
  } catch (error) {
    if (error.status) throw error;
    fail(422, '미리보기를 만들 수 없습니다. 파일 형식과 FFmpeg 설정을 확인하세요.');
  } finally {
    rendering--;
  }
}
