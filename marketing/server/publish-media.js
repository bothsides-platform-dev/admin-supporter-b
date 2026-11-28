import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { publicBase, fail } from './common.js';

const mimeTypes = {
  image: new Set(['image/jpeg', 'image/png', 'image/webp']),
  video: new Set(['video/mp4', 'video/quicktime', 'video/webm']),
};
function signature(key, id, workspace, expires) {
  return createHmac('sha256', key)
    .update(['publish-media', id, workspace, expires].join('\n'))
    .digest('base64url');
}

export function issueMediaUrl(ctx, row) {
  const expires = String(Math.floor(Date.now() / 1000) + 86400);
  const url = new URL(publicBase(ctx) + '/publish-media/' + encodeURIComponent(row.id));
  url.search = new URLSearchParams({
    w: row.workspace_id,
    expires,
    sig: signature(ctx.key, row.id, row.workspace_id, expires),
  });
  return url.href;
}
export function libraryAsset(db, workspaceId, media) {
  const row = db
    .prepare('SELECT id,workspace_id,mime,size FROM media WHERE workspace_id=? AND id=?')
    .get(workspaceId, media.mediaId);
  if (!row || !mimeTypes[media.type]?.has(row.mime))
    fail(400, '워크스페이스의 사진 또는 영상 파일을 선택해 주세요.');
  return row;
}

export async function servePublishMedia(ctx) {
  const { url, db, res, req, method } = ctx;
  if (!['GET', 'HEAD'].includes(method)) fail(405, '요청 방식을 확인해 주세요.');
  const id = url.pathname.slice('/publish-media/'.length),
    workspace = url.searchParams.get('w') || '';
  const expires = url.searchParams.get('expires') || '',
    sig = url.searchParams.get('sig') || '';
  const expected = signature(ctx.key, id, workspace, expires);
  if (
    !/^\d{1,12}$/.test(expires) ||
    Number(expires) < Date.now() / 1000 ||
    !/^[a-zA-Z0-9_-]{43}$/.test(sig) ||
    !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  )
    fail(404, '미디어를 찾을 수 없습니다.');
  const row = db.prepare('SELECT id,mime FROM media WHERE workspace_id=? AND id=?').get(workspace, id);
  if (!row || !Object.values(mimeTypes).some((set) => set.has(row.mime)))
    fail(404, '미디어를 찾을 수 없습니다.');
  const file = join(ctx.dataDir, 'media', row.id),
    { size } = await stat(file);
  let start = 0,
    end = size - 1;
  const headers = {
    'Content-Type': row.mime,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'attachment',
    'Content-Security-Policy': "sandbox; default-src 'none'",
  };
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    }
    if (!match || (!match[1] && !match[2]) || start > end || start >= size) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size }).end();
      return;
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  res.writeHead(req.headers.range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
  if (method === 'HEAD') res.end();
  else await pipeline(createReadStream(file, { start, end }), res);
}
