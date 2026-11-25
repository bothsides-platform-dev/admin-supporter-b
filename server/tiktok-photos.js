import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fail } from './common.js';
import { issueMediaUrl } from './publish-media.js';

const exec = promisify(execFile);
const formats = new Map([
  ['image/jpeg', 'jpeg_pipe'],
  ['image/webp', 'webp_pipe'],
]);

function publicUrl(raw) {
  const url = typeof raw === 'string' && URL.parse(raw);
  return url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !isIP(url.hostname.replace(/^\[|\]$/g, '')) &&
    url.hostname.includes('.') &&
    !/\.(localhost|local)$/i.test(url.hostname)
    ? url
    : null;
}

function verifiedUrl(raw, env) {
  const url = publicUrl(raw);
  if (!url) return false;
  return (env?.TIKTOK_VERIFIED_URL_PREFIXES || '').split(/[\s,]+/).some((value) => {
    const prefix = publicUrl(value);
    if (!prefix || prefix.origin !== url.origin || prefix.search) return false;
    const path = prefix.pathname.endsWith('/') ? prefix.pathname : prefix.pathname + '/';
    return url.pathname.startsWith(path);
  });
}

const asset = (db, workspaceId, id) =>
  db
    .prepare('SELECT id,workspace_id,mime,size FROM media WHERE workspace_id=? AND id=?')
    .get(workspaceId, id);

export function tiktokPhotoSourceIssue(db, workspaceId, files, { origin, env }) {
  for (const photo of files) {
    if (!photo.mediaId) {
      if (!verifiedUrl(photo.url, env))
        return '사진 URL은 TikTok에서 소유권을 검증한 공개 HTTPS 경로를 TIKTOK_VERIFIED_URL_PREFIXES에 등록한 뒤 사용할 수 있습니다.';
      continue;
    }
    const row = asset(db, workspaceId, photo.mediaId);
    if (!row || !formats.has(row.mime) || !row.size || row.size > 20 * 1024 * 1024)
      return '이 워크스페이스에서 파일당 20MB 이하의 JPEG 또는 WebP 사진을 선택해 주세요.';
    if (!publicUrl(origin))
      return '라이브러리 사진 발행에는 TikTok에서 소유권을 검증한 공개 HTTPS APP_ORIGIN이 필요합니다.';
  }
  return '';
}

async function checkImage(path, row) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || row.size !== info.size) fail(409, '라이브러리 사진 원본을 확인해 주세요.');
  let stream;
  try {
    const { stdout } = await exec(
      'ffprobe',
      [
        '-v',
        'error',
        '-max_alloc',
        '134217728',
        '-protocol_whitelist',
        'file',
        '-f',
        formats.get(row.mime),
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'json',
        path,
      ],
      { timeout: 8000, maxBuffer: 65536, killSignal: 'SIGKILL' },
    );
    stream = JSON.parse(stdout).streams?.[0];
  } catch (error) {
    if (error.code === 'ENOENT') fail(409, '라이브러리 사진을 확인하려면 서버에 FFprobe를 설치하세요.');
  }
  if (!stream?.width || !stream.height) fail(409, 'JPEG 또는 WebP 사진 원본을 확인해 주세요.');
  if (Math.min(stream.width, stream.height) > 1080 || Math.max(stream.width, stream.height) > 1920)
    fail(409, 'TikTok 사진은 가로 또는 세로 방향 1080p(1920×1080) 이내여야 합니다.');
}

export async function tiktokPhotoUrls(ctx, workspaceId, files) {
  const urls = [];
  for (const photo of files) {
    if (photo.mediaId) {
      const row = asset(ctx.db, workspaceId, photo.mediaId);
      await checkImage(join(ctx.dataDir, 'media', row.id), row);
      urls.push(issueMediaUrl(ctx, row));
    } else urls.push(photo.url);
  }
  return urls;
}
