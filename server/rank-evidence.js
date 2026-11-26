import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import { fail } from './common.js';
import { captureDays } from './rank-mobile.js';

const day = 86_400_000,
  kst = 9 * 3600000;
const formatDate = (at) => new Date(at + kst).toISOString().slice(0, 10);
const labels = { shop: '쇼핑', cafe: '카페', blog: '블로그', place: '플레이스' };
const safe = (s) =>
  s
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_ -]/gu, '')
    .trim()
    .slice(0, 30) || '미지정';
function imageName(row) {
  const u = new URL(row.url);
  const number =
    u.searchParams.get('logNo') ||
    u.searchParams.get('articleid') ||
    u.pathname.match(/\/(\d+)(?:\/|$)(?!.*\/\d+(?:\/|$))/)?.[1] ||
    '';
  const rank = row.ad_rank
    ? '광고' + row.ad_rank + '위'
    : row.local_rank
      ? row.local_rank + '위'
      : row.visible
        ? '노출'
        : '미노출';
  const stamp = new Date(row.at + kst).toISOString().slice(11, 19).replaceAll(':', '');
  return (
    [
      number,
      row.advertiser,
      labels[row.category],
      row.title?.slice(0, 30),
      row.keyword,
      rank,
      stamp,
      row.id.slice(0, 8),
    ]
      .filter(Boolean)
      .map(safe)
      .join('_') +
    '.' +
    row.ext
  );
}
const select = `SELECT j.id,j.keyword,j.url,j.category,j.advertiser,j.title,j.visible,j.ad_rank,j.local_rank,i.at,i.ext
  FROM rank_capture_images i JOIN rank_mobile j ON j.id=i.job JOIN rank_targets t ON t.id=j.target WHERE t.workspace_id=? AND i.at>?`;
function parseDate(value) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) fail(400, '날짜를 YYYY-MM-DD로 선택하세요.');
  const t = Date.parse(value + 'T00:00:00+09:00');
  if (!Number.isFinite(t) || formatDate(t) !== value) fail(400, '올바른 날짜를 선택하세요.');
  return t;
}

export async function rankEvidence(ctx) {
  const match = /^\/api\/ranks\/evidence\/(archive|[a-f0-9-]{36})$/.exec(ctx.pathname);
  if (!match) return false;
  if (ctx.method !== 'GET') fail(405, '허용하지 않는 요청입니다.');
  const { db, res, url, workspaceId } = ctx,
    now = ctx.now?.() ?? Date.now(),
    oldest = now - captureDays * day;
  const bytes = db.prepare('SELECT image FROM rank_capture_images WHERE job=? AND at>?');
  if (match[1] !== 'archive') {
    const row = db.prepare(select + ' AND j.id=?').get(workspaceId, oldest, match[1]);
    if (!row) fail(404, '보관 중인 캡처가 없습니다.');
    res.writeHead(200, {
      'Content-Type': 'image/' + (row.ext === 'jpg' ? 'jpeg' : row.ext),
      'Content-Disposition':
        (url.searchParams.get('download') === '1' ? 'attachment' : 'inline') +
        "; filename*=UTF-8''" +
        encodeURIComponent(imageName(row)),
    });
    res.end(bytes.get(row.id, oldest).image);
    return true;
  }
  const from = parseDate(url.searchParams.get('from') || formatDate(now - 6 * day));
  const until = parseDate(url.searchParams.get('to') || formatDate(now)) + day;
  if (until <= from || until - from > captureDays * day)
    fail(400, '조회 기간은 1일부터 90일까지 선택하세요.');
  const advertiser = url.searchParams.get('advertiser');
  const rows = db
    .prepare(
      select +
        ' AND i.at>=? AND i.at<?' +
        (advertiser ? ' AND j.advertiser=?' : '') +
        ' ORDER BY i.at,j.id',
    )
    .all(workspaceId, oldest, from, until, ...(advertiser ? [advertiser] : []));
  if (!rows.length) fail(404, '선택한 기간에 보관 중인 캡처가 없습니다.');
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="rank-captures.zip"',
  });
  const archive = new ZipArchive({ store: true });
  const output = pipeline(archive, res);
  try {
    for (const row of rows) {
      // Defer loading bytes until archiver reads this entry. Limit memory to one image per download.
      const source = Readable.from(
        (function* () {
          const data = bytes.get(row.id, oldest);
          if (!data) throw Error('다운로드 중 캡처가 삭제되었습니다.');
          yield Buffer.from(data.image.buffer, data.image.byteOffset, data.image.byteLength);
        })(),
      );
      archive.append(source, {
        name: [
          formatDate(row.at),
          safe(row.advertiser),
          row.ad_rank ? '광고순위' : '일반순위',
          imageName(row),
        ].join('/'),
      });
    }
    await Promise.all([archive.finalize(), output]);
  } catch (err) {
    archive.destroy(err);
    res.destroy();
    await output.catch(() => {});
  }
  return true;
}
