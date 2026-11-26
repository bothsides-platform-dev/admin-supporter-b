import { openAsBlob } from 'node:fs';
import { join } from 'node:path';
import { fail } from './common.js';
import { xMediaIssue, xMediaTypes } from '../public/post-channels.js';

const api = 'https://api.x.com/2/media/upload';
const chunkSize = 4 * 1024 * 1024;
const reconnect = '계정 연결에서 X 미디어 업로드 권한을 다시 승인해 주세요.';

export function initXMedia(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS x_media_grants(account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS x_media_uploads(
      post_id TEXT NOT NULL, account_id TEXT NOT NULL, position INTEGER NOT NULL, media_id TEXT NOT NULL,
      remote_id TEXT NOT NULL, next_check INTEGER NOT NULL, expires INTEGER NOT NULL,
      PRIMARY KEY(post_id,account_id,position,media_id),
      FOREIGN KEY(post_id,account_id) REFERENCES deliveries(post_id,account_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS x_media_check ON x_media_uploads(next_check) WHERE next_check>0
  `);
}

export function setMediaGrant(db, accountId, scope, requested = false) {
  if (typeof scope === 'string' ? scope.split(/\s+/).includes('media.write') : requested)
    db.prepare('INSERT OR IGNORE INTO x_media_grants VALUES(?)').run(accountId);
  else db.prepare('DELETE FROM x_media_grants WHERE account_id=?').run(accountId);
}

function selected(db, workspaceId, target) {
  const files = target.media ?? [];
  const issue = xMediaIssue(files);
  if (issue) fail(409, issue);
  if (!files.length) return [];
  if (
    !db
      .prepare(
        "SELECT 1 FROM x_media_grants g JOIN social_accounts a ON a.id=g.account_id WHERE a.id=? AND a.workspace_id=? AND a.channel='x'",
      )
      .get(target.accountId, workspaceId)
  )
    fail(409, reconnect);
  const lookup = db.prepare('SELECT id,mime,size FROM media WHERE id=? AND workspace_id=?');
  return files.map((file) => {
    const row = lookup.get(file.mediaId, workspaceId);
    if (!row || xMediaTypes[row.mime] !== file.type)
      fail(409, 'X에는 워크스페이스의 JPG, PNG, WebP, GIF, MP4, MOV, WebM 파일을 첨부할 수 있습니다.');
    const maximum = { image: 5 * 1024 ** 2, gif: 15 * 1024 ** 2, video: 4 * 1024 ** 3 }[file.type];
    if (!row.size || row.size > maximum)
      fail(409, 'X 사진은 5MB, GIF는 15MB, 라이브러리 동영상은 4GB까지 지원합니다.');
    return { ...row, category: 'tweet_' + file.type };
  });
}

export function xTargetIssue(db, workspaceId, target, sharedText) {
  try {
    const files = selected(db, workspaceId, target);
    if (!files.length && !(target.text ?? sharedText)?.trim()) return 'X 원고나 미디어를 입력해 주세요.';
    return '';
  } catch (err) {
    if (err.status) return err.message;
    throw err;
  }
}

function matchesType(bytes, mime) {
  const hex = bytes.toString('hex');
  if (mime === 'image/png') return hex.startsWith('89504e470d0a1a0a');
  if (mime === 'image/jpeg') return hex.startsWith('ffd8ff');
  if (mime === 'image/gif') return /^GIF8[79]a/.test(bytes.toString('ascii'));
  if (mime === 'image/webp')
    return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (mime === 'video/webm') return hex.startsWith('1a45dfa3');
  const atom = bytes.toString('ascii', 4, 8);
  return atom === 'ftyp' || (mime === 'video/quicktime' && ['moov', 'mdat', 'wide'].includes(atom));
}

async function uploadRequest(ctx, token, path, options = {}) {
  const res = await ctx.request(api + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + token, ...options.headers },
    signal: AbortSignal.timeout(60000),
    redirect: 'error',
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) fail(409, reconnect);
    const err = new Error('X 미디어 요청을 완료할 수 없습니다 (HTTP ' + res.status + ').');
    err.retryable = res.status === 429 || res.status >= 500;
    throw err;
  }
  return res;
}

function pending() {
  const error = new Error('X에서 첨부 파일을 처리하고 있습니다.');
  error.pendingX = true;
  throw error;
}

function processing(info, expires, statusCheck = false) {
  if ((!info && !statusCheck) || info?.state === 'succeeded') return 0;
  if (info?.state === 'failed')
    fail(409, 'X에서 첨부 파일 처리를 거절했습니다. 파일 형식과 영상 인코딩을 확인해 주세요.');
  if (!['pending', 'in_progress'].includes(info?.state))
    fail(409, 'X 미디어 처리 상태를 확인할 수 없습니다.');
  const seconds = Number(info.check_after_secs ?? 2);
  return Math.min(expires, Date.now() + (Number.isFinite(seconds) ? Math.max(1, seconds) : 2) * 1000);
}

async function upload(ctx, token, asset) {
  const file = await openAsBlob(join(ctx.dataDir, 'media', asset.id), { type: asset.mime });
  if (
    file.size !== asset.size ||
    !matchesType(Buffer.from(await file.slice(0, 16).arrayBuffer()), asset.mime)
  )
    fail(409, 'X 첨부 파일의 내용과 파일 형식이 일치하지 않습니다.');
  const initialized = await (
    await uploadRequest(ctx, token, '/initialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        media_type: asset.mime,
        media_category: asset.category,
        total_bytes: asset.size,
      }),
    })
  ).json();
  const id = initialized.data?.id;
  if (typeof id !== 'string' || !/^\d{1,19}$/.test(id))
    fail(409, 'X에서 유효한 미디어 ID를 받지 못했습니다.');
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const data = new FormData();
    data.set('segment_index', String(offset / chunkSize));
    data.set('media', file.slice(offset, offset + chunkSize, asset.mime), 'segment');
    await uploadRequest(ctx, token, '/' + id + '/append', { method: 'POST', body: data });
  }
  const response = await (
    await uploadRequest(ctx, token, '/' + id + '/finalize', { method: 'POST' })
  ).json();
  if (response.data?.id !== id) fail(409, 'X에서 미디어 업로드 완료를 확인하지 못했습니다.');
  const ttl = Number(response.data.expires_after_secs ?? initialized.data.expires_after_secs ?? 86400);
  if (!Number.isFinite(ttl) || ttl <= 0) fail(409, 'X 미디어 업로드가 만료되었습니다.');
  const expires = Date.now() + ttl * 1000;
  return { id, expires, next: processing(response.data.processing_info, expires) };
}

export async function uploadXMedia(ctx, account, token, target) {
  const { db, postId, position, partOwner } = ctx;
  const assets = selected(db, account.workspace_id, target);
  if (!assets.length) return [];
  // The upload is private. Only the leased worker may attach its ID to the public Post.
  function checkLease() {
    if (
      !db
        .prepare(
          `SELECT 1 FROM thread_parts t JOIN deliveries d USING(post_id,account_id)
      WHERE t.post_id=? AND t.account_id=? AND t.position=? AND t.owner=? AND t.state='pending' AND d.status='sending'`,
        )
        .get(postId, account.id, position, partOwner)
    )
      fail(409, 'X 미디어를 준비하던 작업이 종료되었습니다.');
    if (
      !db
        .prepare(
          'SELECT 1 FROM x_media_grants g JOIN social_accounts a ON g.account_id=a.id WHERE a.id=? AND a.workspace_id=?',
        )
        .get(account.id, account.workspace_id)
    )
      fail(409, reconnect);
  }
  const ids = [];
  try {
    for (const asset of assets) {
      checkLease();
      const key = [postId, account.id, position, asset.id];
      let row = db
        .prepare(
          'SELECT * FROM x_media_uploads WHERE post_id=? AND account_id=? AND position=? AND media_id=?',
        )
        .get(...key);
      if (!row) {
        const { id, expires, next } = await upload(ctx, token, asset);
        checkLease();
        db.prepare('INSERT INTO x_media_uploads VALUES(?,?,?,?,?,?,?)').run(...key, id, next, expires);
        row = { remote_id: id, expires, next_check: next };
      }
      if (row.expires <= Date.now())
        fail(409, 'X 미디어 처리 시간이 만료되었습니다. 파일을 확인해 다시 예약해 주세요.');
      if (row.next_check > Date.now()) pending();
      if (row.next_check) {
        let next;
        try {
          const result = await (
            await uploadRequest(ctx, token, '?command=STATUS&media_id=' + row.remote_id)
          ).json();
          if (result.data?.id !== row.remote_id) fail(409, 'X 미디어 상태 응답을 확인할 수 없습니다.');
          next = processing(result.data.processing_info, row.expires, true);
        } catch (err) {
          if (err.status || err.retryable === false) throw err;
          next = Math.min(row.expires, Date.now() + 30000);
        }
        checkLease();
        db.prepare(
          'UPDATE x_media_uploads SET next_check=? WHERE post_id=? AND account_id=? AND position=? AND media_id=?',
        ).run(next, ...key);
        if (next) pending();
      }
      ids.push(row.remote_id);
    }
  } catch (err) {
    if (err.pendingX || err.status === 409) throw err;
    fail(
      409,
      err.retryable !== undefined ? err.message : 'X에 첨부할 파일을 읽거나 전송하지 못했습니다.',
    );
  }
  return ids;
}
