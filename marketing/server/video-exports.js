import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { ZipArchive } from 'archiver';
import { fail, stringField } from './common.js';

const execute = promisify(execFile);
const platforms = new Map([
  ['douyin', ['Douyin (抖音)', 'https://creator.douyin.com/']],
  ['xiaohongshu', ['샤오홍슈 (小红书)', 'https://creator.xiaohongshu.com/']],
  ['bilibili', ['Bilibili (哔哩哔哩)', 'https://member.bilibili.com/']],
]);
const active = new WeakMap();

export function renderedJob(db, workspace, resultId) {
  const row = db
    .prepare(
      `SELECT title,output_duration AS duration,subtitles,NULL AS scenes,NULL AS timings
    FROM video_clips WHERE workspace_id=? AND result_id=? AND status='done'
    UNION ALL SELECT title,output_duration,NULL,scenes,timings FROM video_scene_jobs
      WHERE workspace_id=? AND result_id=? AND status='done'`,
    )
    .get(workspace, resultId, workspace, resultId);
  if (!row) fail(404, '이 워크스페이스에서 내보낸 영상을 찾을 수 없습니다.');
  return row;
}

function attachment(res, type, name) {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encoded);
}
export async function sendVideoExport(ctx, { job, path, getCaptions, subtitlesOnly, authorize }) {
  const { body, db, res } = ctx;
  if ((active.get(db) || 0) >= 4) fail(429, '다른 파일을 내보내는 중입니다. 잠시 후 다시 시도하세요.');
  active.set(db, (active.get(db) || 0) + 1);
  try {
    if (subtitlesOnly) {
      const srt = await getCaptions();
      if (!srt.trim()) fail(422, '이 영상에 내보낼 자막이 없습니다.');
      authorize?.();
      attachment(res, 'application/x-subrip; charset=utf-8', job.title + '.srt');
      res.end(srt);
      return;
    }
    const channel = platforms.get(body.platform);
    if (!channel) fail(400, '영상 패키지를 받을 채널을 선택하세요.');
    const cover = body.coverSecond ?? 0;
    if (typeof cover !== 'number' || !Number.isFinite(cover) || cover < 0 || cover >= job.duration)
      fail(400, '영상 안에서 표지로 쓸 시각을 선택하세요.');
    const title = stringField(body.title ?? job.title, '게시 제목', 150);
    const caption = stringField(body.caption ?? '', '게시 본문', 5000, false);
    const tags = stringField(body.tags ?? '', '태그', 500, false);
    // Seek to the frame that is visible at this time, including the last frame before EOF.
    const frameTime = Math.floor(cover * 30) / 30;
    const { stdout: jpeg } = await execute(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        'mov',
        '-ss',
        String(frameTime),
        '-i',
        path,
        '-map',
        '0:v:0',
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-q:v',
        '2',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', timeout: 30000, maxBuffer: 16 * 1024 ** 2, killSignal: 'SIGKILL' },
    );
    if (!jpeg.length) fail(422, '표지 프레임을 찾지 못했습니다. 앞쪽 시각을 선택하세요.');
    const srt = await getCaptions();
    authorize?.();
    const archive = new ZipArchive({ store: true });
    const video = createReadStream(path);
    video.on('error', (e) => archive.destroy(e));
    attachment(res, 'application/zip', job.title + '-' + body.platform + '.zip');
    const stream = pipeline(archive, res);
    try {
      archive.append(video, { name: 'video.mp4' });
      archive.append(jpeg, { name: 'cover.jpg' });
      archive.append(['标题', title, '', '正文', caption, '', '话题', tags].join('\r\n'), {
        name: 'copy.txt',
      });
      if (srt.trim()) archive.append(srt, { name: 'subtitles.srt' });
      const guide = [
        channel[0] + ' 영상 업로드',
        channel[1],
        '',
        'video.mp4를 동영상 게시물로 업로드하세요.',
        'cover.jpg를 표지로 선택하고 copy.txt의 제목·본문·태그를 게시 화면에 입력하세요.',
        ...(srt.trim() ? ['subtitles.srt에서 최종 영상 시각에 맞춘 자막을 확인할 수 있습니다.'] : []),
        '미리보기에서 영상과 표지를 확인한 뒤 해당 채널에서 게시하세요.',
      ];
      archive.append(guide.join('\r\n'), { name: 'checklist.txt' });
      await Promise.all([archive.finalize(), stream]);
    } finally {
      video.destroy();
      archive.destroy();
    }
  } finally {
    active.set(db, active.get(db) - 1);
  }
}
