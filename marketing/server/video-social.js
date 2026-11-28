import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fail, transaction } from './common.js';
import { probeVideo } from './videos.js';
import { resolveMetaReceipt } from './meta.js';
import { linkedinHeaders } from './linkedin.js';
import { advanceLinkedInVideo } from './linkedin-video.js';
import { isTikTokPhoto, tiktokSettingsIssue } from '../public/tiktok-post.js';
import { tiktokPhotoSourceIssue, tiktokPhotoUrls } from './tiktok-photos.js';

const google = 'https://www.googleapis.com';
const tiktok = 'https://open.tiktokapis.com/v2';
const privacyLevels = [
  'PUBLIC_TO_EVERYONE',
  'MUTUAL_FOLLOW_FRIENDS',
  'FOLLOWER_OF_CREATOR',
  'SELF_ONLY',
];
export const videoProviders = {
  youtube: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope:
      'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
  },
  tiktok: {
    authorize: 'https://www.tiktok.com/v2/auth/authorize/',
    token: tiktok + '/oauth/token/',
    scope: 'user.info.basic,user.info.stats,video.publish,video.list',
  },
};

function call(ctx, url, options = {}, timeout = 30_000) {
  return ctx.request(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
}
async function readJson(response) {
  if (!response.ok) fail(502, '영상 채널 요청에 실패했습니다 (HTTP ' + response.status + ').');
  // Public TikTok post IDs are int64. Keep their decimal representation intact.
  const result = JSON.parse(await response.text(), (_key, value, info) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && /^\d+$/.test(info.source)
      ? info.source
      : value,
  );
  if (result.error && result.error.code !== 'ok')
    fail(502, '영상 채널이 요청을 거절했습니다. 계정 권한과 게시 설정을 확인하세요.');
  return result;
}
const bearer = (token) => ({ Authorization: 'Bearer ' + token });
export async function videoExchange(ctx, channel, fields) {
  const prefix = channel.toUpperCase(),
    id = ctx.env[prefix + '_CLIENT_ID'],
    secret = ctx.env[prefix + '_CLIENT_SECRET'];
  const body = new URLSearchParams({
    ...fields,
    [channel === 'tiktok' ? 'client_key' : 'client_id']: id,
    client_secret: secret,
  });
  return readJson(await call(ctx, videoProviders[channel].token, { method: 'POST', body }));
}
export async function videoProfile(ctx, channel, access) {
  const youtube = channel === 'youtube';
  const url = youtube
    ? google + '/youtube/v3/channels?part=snippet&mine=true'
    : tiktok + '/user/info/?fields=open_id,display_name';
  const data = await readJson(await call(ctx, url, { headers: bearer(access) }));
  const item = youtube ? data.items?.[0] : data.data?.user;
  const id = youtube ? item?.id : item?.open_id;
  if (!id) fail(409, '연결할 영상 채널을 찾을 수 없습니다.');
  return { id: String(id), name: (youtube ? item.snippet?.title : item.display_name) || String(id) };
}
async function tikPost(ctx, path, access, payload) {
  const response = await call(ctx, tiktok + '/post/publish/' + path + '/', {
    method: 'POST',
    headers: { ...bearer(access), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (path === 'status/fetch' && response.status === 400) {
    const reply = await response.json().catch(() => ({}));
    if (reply.error?.code === 'invalid_publish_id')
      fail(410, 'TikTok에서 게시 추적 번호를 찾을 수 없습니다. 계정에서 발행 여부를 확인하세요.');
    fail(502, 'TikTok 게시 결과를 조회할 수 없습니다.');
  }
  if (
    path === 'content/init' &&
    response.status >= 400 &&
    response.status < 500 &&
    response.status !== 408
  ) {
    const reply = await response.json().catch(() => ({}));
    if (reply.error?.code === 'url_ownership_unverified')
      fail(
        409,
        'TikTok이 사진 URL 소유권을 확인하지 못했습니다. 개발자 앱의 도메인 또는 URL 경로 검증을 완료하세요.',
      );
    fail(
      409,
      'TikTok에서 사진 게시 요청을 거절했습니다. 계정 권한·공개 범위·게시 한도를 확인하세요 (HTTP ' +
        response.status +
        ').',
    );
  }
  const data = await readJson(response);
  if (!data.data || data.error?.code !== 'ok') fail(502, 'TikTok 응답을 확인할 수 없습니다.');
  return data.data;
}
export async function videoOptions(ctx, account, access) {
  if (account.channel !== 'tiktok') fail(400, 'TikTok 계정을 선택하세요.');
  const data = await tikPost(ctx, 'creator_info/query', access, {});
  if (!Array.isArray(data.privacy_level_options))
    fail(502, 'TikTok의 최신 공개 범위를 확인할 수 없습니다.');
  return {
    displayName: data.creator_nickname || data.creator_username || account.name,
    privacyLevels: data.privacy_level_options.filter((value) => privacyLevels.includes(value)),
    commentDisabled: data.comment_disabled === true,
    duetDisabled: data.duet_disabled === true,
    stitchDisabled: data.stitch_disabled === true,
    maxDurationSeconds:
      Number.isFinite(data.max_video_post_duration_sec) && data.max_video_post_duration_sec > 0
        ? data.max_video_post_duration_sec
        : null,
  };
}

export function validateVideoTarget(db, workspaceId, target, commonText, config = {}) {
  const o = target.options ?? {},
    text = target.text ?? commonText ?? '';
  if (target.channel === 'tiktok') {
    const issue = tiktokSettingsIssue(target);
    if (issue) return issue;
    if (isTikTokPhoto(target)) {
      if (text.length > 4000) return 'TikTok 사진 설명은 4,000자까지 입력할 수 있습니다.';
      return tiktokPhotoSourceIssue(db, workspaceId, target.media, config) || null;
    }
  }
  if (
    target.media?.length !== 1 ||
    target.media[0].type !== 'video' ||
    typeof target.media[0].mediaId !== 'string'
  )
    return '워크스페이스 라이브러리에서 영상 한 개를 선택하세요.';
  const media = db
    .prepare('SELECT mime FROM media WHERE id=? AND workspace_id=?')
    .get(target.media[0].mediaId, workspaceId);
  if (!media?.mime.startsWith('video/')) return '선택한 원본 영상이 이 워크스페이스에 없습니다.';
  if (target.channel === 'youtube') {
    if (!o.title?.trim() || o.title.length > 100 || /[<>]/.test(o.title))
      return 'YouTube 제목을 100자 이내로 입력하고 꺾쇠를 제거하세요.';
    if (Buffer.byteLength(text) > 5000 || /[<>]/.test(text))
      return 'YouTube 설명은 꺾쇠 없이 UTF-8 5,000바이트까지 입력할 수 있습니다.';
    if (
      !['private', 'unlisted', 'public'].includes(o.privacyStatus) ||
      typeof o.madeForKids !== 'boolean'
    )
      return 'YouTube 공개 범위와 아동용 여부를 선택하세요.';
  } else if (target.channel === 'tiktok') {
    if (!['video/mp4', 'video/webm', 'video/quicktime'].includes(media.mime))
      return 'TikTok용 MP4, MOV 또는 WebM 영상을 선택하세요.';
    if (text.length > 2200) return 'TikTok 설명은 2,200자까지 입력할 수 있습니다.';
  } else return '지원하지 않는 영상 채널입니다.';
  return null;
}

function uploadUrl(raw, channel) {
  const url = URL.parse(raw);
  const hostOk =
    channel === 'youtube'
      ? ['www.googleapis.com', 'youtube.googleapis.com', 'upload.youtube.com'].includes(url?.hostname)
      : url?.hostname.endsWith('.tiktokapis.com');
  if (!hostOk || url.protocol !== 'https:' || url.username || url.password || url.port)
    fail(502, '채널에서 유효한 업로드 주소를 받지 못했습니다.');
  return url.href;
}
async function putRange(ctx, url, file, start, end, headers) {
  const stream = createReadStream(file.path, { start, end });
  try {
    return await call(
      ctx,
      url,
      {
        method: 'PUT',
        duplex: 'half',
        body: stream,
        headers: {
          ...headers,
          'Content-Type': file.mime,
          'Content-Length': String(end - start + 1),
          'Content-Range': 'bytes ' + start + '-' + end + '/' + file.size,
        },
      },
      10 * 60_000,
    );
  } finally {
    stream.destroy();
  }
}
async function youtubeUpload(ctx, file, access, options, text) {
  const headers = bearer(access);
  const response = await call(
    ctx,
    google + '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'X-Upload-Content-Length': String(file.size),
        'X-Upload-Content-Type': file.mime,
      },
      body: JSON.stringify({
        snippet: { title: options.title, description: text, categoryId: '22' },
        status: {
          privacyStatus: options.privacyStatus,
          selfDeclaredMadeForKids: options.madeForKids,
          containsSyntheticMedia: options.containsSyntheticMedia === true,
        },
      }),
    },
  );
  if (!response.ok) fail(409, 'YouTube가 업로드 시작을 거절했습니다 (HTTP ' + response.status + ').');
  const url = uploadUrl(response.headers.get('location'), 'youtube');
  let start = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    let transfer;
    try {
      transfer = await putRange(ctx, url, file, start, file.size - 1, headers);
    } catch {
      /* Query this session before sending any more bytes. */
    }
    if (!transfer || transfer.status >= 500) {
      await transfer?.body?.cancel();
      transfer = await call(ctx, url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Length': '0', 'Content-Range': 'bytes */' + file.size },
      });
    }
    if (transfer.status === 308) {
      const range = transfer.headers.get('range');
      const match = range && /^bytes=0-(\d+)$/.exec(range);
      if (range && !match) fail(502, 'YouTube가 반환한 업로드 범위를 확인할 수 없습니다.');
      const next = match ? Number(match[1]) + 1 : 0;
      if (!Number.isSafeInteger(next) || next < start || next >= file.size)
        fail(502, 'YouTube 업로드 결과를 확인할 수 없습니다.');
      const retryAfter = transfer.headers.get('retry-after');
      if (retryAfter) {
        const seconds = /^\d+$/.test(retryAfter)
          ? Number(retryAfter)
          : (Date.parse(retryAfter) - Date.now()) / 1000;
        if (seconds > 60)
          fail(502, 'YouTube에서 재개 대기를 요청했습니다. 채널에서 업로드 상태를 확인하세요.');
        if (seconds > 0) await delay(seconds * 1000);
      }
      start = next;
      await transfer.body?.cancel();
      continue;
    }
    const video = await readJson(transfer);
    if (!video.id) fail(502, 'YouTube에서 영상 ID를 반환하지 않았습니다.');
    return String(video.id);
  }
  fail(502, 'YouTube 업로드를 완료하지 못했습니다. 채널에서 상태를 확인하세요.');
}

function pending(receipt) {
  return Object.assign(new Error('TikTok에서 게시 결과를 확인하고 있습니다.'), {
    pendingVideo: true,
    receipt,
  });
}
async function tikResult(ctx, access, receipt) {
  const state = await tikPost(ctx, 'status/fetch', access, { publish_id: receipt });
  if (state.status === 'FAILED') {
    const reason = /^[a-z_]{1,90}$/.test(state.fail_reason) ? ' (' + state.fail_reason + ')' : '';
    fail(409, 'TikTok에서 게시에 실패했습니다.' + reason);
  }
  if (state.status !== 'PUBLISH_COMPLETE') throw pending(receipt);
  const id = state.publicaly_available_post_id?.[0];
  return id == null ? null : String(id);
}
function saveTikReceipt(ctx, account, receipt) {
  if (typeof receipt !== 'string' || !receipt || receipt.length > 256)
    fail(502, 'TikTok 게시 추적 ID를 받지 못했습니다. 원래 채널에서 발행 여부를 확인해 주세요.');
  if (ctx.postId)
    ctx.db
      .prepare(
        "UPDATE deliveries SET external_id=?,updated=? WHERE post_id=? AND account_id=? AND status='sending'",
      )
      .run(receipt, Date.now(), ctx.postId, account.id);
}

async function confirmedTikResult(ctx, access, receipt) {
  try {
    const id = await tikResult(ctx, access, receipt);
    if (id) return id;
  } catch (error) {
    if (error.status === 409 || error.status === 410) throw error;
  }
  throw pending(receipt);
}

async function tikPhoto(ctx, account, access, target, text) {
  const urls = await tiktokPhotoUrls(ctx, account.workspace_id, target.media);
  const o = target.options,
    current = await videoOptions(ctx, account, access);
  if (!current.privacyLevels.includes(o.privacyLevel))
    fail(409, 'TikTok 계정의 공개 범위가 변경됐습니다. 다시 선택하세요.');
  const data = await tikPost(ctx, 'content/init', access, {
    media_type: 'PHOTO',
    post_mode: 'DIRECT_POST',
    is_aigc: o.containsSyntheticMedia === true,
    source_info: { source: 'PULL_FROM_URL', photo_images: urls, photo_cover_index: o.coverIndex ?? 0 },
    post_info: {
      title: o.photoTitle || '',
      description: text,
      privacy_level: o.privacyLevel,
      disable_comment: current.commentDisabled || o.disableComment !== false,
      auto_add_music: o.autoAddMusic === true,
      brand_content_toggle: o.brandContentToggle === true,
      brand_organic_toggle: o.brandOrganicToggle === true,
    },
  });
  saveTikReceipt(ctx, account, data.publish_id);
  return confirmedTikResult(ctx, access, data.publish_id);
}
async function tikUpload(ctx, account, access, target, text, file) {
  const options = target.options,
    current = await videoOptions(ctx, account, access);
  if (!current.privacyLevels.includes(options.privacyLevel))
    fail(409, 'TikTok 계정의 공개 범위가 변경됐습니다. 다시 선택하세요.');
  const { duration } = await probeVideo(file.path);
  if (!current.maxDurationSeconds) fail(409, 'TikTok 계정의 영상 길이 제한을 확인할 수 없습니다.');
  if (duration > current.maxDurationSeconds + 0.05)
    fail(409, 'TikTok 계정의 영상 길이 제한을 초과했습니다.');
  const chunkSize = Math.min(file.size, 8 * 1024 * 1024);
  const count = Math.floor(file.size / chunkSize);
  const data = await tikPost(ctx, 'video/init', access, {
    post_info: {
      title: text,
      privacy_level: options.privacyLevel,
      disable_comment: current.commentDisabled || options.disableComment !== false,
      disable_duet: current.duetDisabled || options.disableDuet !== false,
      disable_stitch: current.stitchDisabled || options.disableStitch !== false,
      brand_content_toggle: options.brandContentToggle === true,
      brand_organic_toggle: options.brandOrganicToggle === true,
      is_aigc: options.containsSyntheticMedia === true,
    },
    source_info: {
      source: 'FILE_UPLOAD',
      video_size: file.size,
      chunk_size: chunkSize,
      total_chunk_count: count,
    },
  });
  const receipt = data.publish_id,
    url = uploadUrl(data.upload_url, 'tiktok');
  saveTikReceipt(ctx, account, receipt);
  for (let i = 0; i < count; i++) {
    const last = i === count - 1,
      end = last ? file.size - 1 : (i + 1) * chunkSize - 1;
    let res;
    try {
      res = await putRange(ctx, url, file, i * chunkSize, end, {});
      if (res.status >= 500) {
        await res.body?.cancel();
        res = await putRange(ctx, url, file, i * chunkSize, end, {});
      }
    } catch {
      if (last) throw pending(receipt);
      fail(409, 'TikTok으로 영상을 전송하는 중 연결이 끊겼습니다.');
    }
    await res.body?.cancel();
    if (res.status !== (last ? 201 : 206)) {
      if (last && (res.status >= 500 || res.status === 416)) throw pending(receipt);
      fail(409, 'TikTok 영상 업로드가 거절되었습니다 (HTTP ' + res.status + ').');
    }
  }
  // Polling failures after the last byte cannot prove the post failed. Reconcile using its existing receipt.
  return confirmedTikResult(ctx, access, receipt);
}

export async function publishVideo(ctx, account, access, target, text) {
  const issue = validateVideoTarget(ctx.db, account.workspace_id, target, text, ctx);
  if (issue) fail(409, issue);
  if (isTikTokPhoto(target)) return tikPhoto(ctx, account, access, target, text ?? '');
  const media = ctx.db
    .prepare('SELECT id,mime,size FROM media WHERE id=? AND workspace_id=?')
    .get(target.media[0].mediaId, account.workspace_id);
  const path = join(ctx.dataDir, 'media', media.id);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || !info.size || info.size !== media.size)
    fail(409, '영상 파일이 라이브러리 데이터와 일치하지 않습니다.');
  const file = { ...media, path };
  const heartbeat =
    ctx.postId &&
    setInterval(() => {
      ctx.db
        .prepare("UPDATE deliveries SET updated=? WHERE post_id=? AND account_id=? AND status='sending'")
        .run(Date.now(), ctx.postId, account.id);
    }, 30_000);
  try {
    return account.channel === 'youtube'
      ? await youtubeUpload(ctx, file, access, target.options, text ?? '')
      : await tikUpload(ctx, account, access, target, text ?? '', file);
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }
}

export async function reconcileVideoDelivery(ctx, getAccess) {
  const { db } = ctx,
    now = Date.now();
  // A short claim interval prevents multiple workers from polling the same receipt simultaneously.
  const job = transaction(db, () => {
    const row = db
      .prepare(
        `SELECT d.post_id,d.account_id,d.external_id FROM deliveries d JOIN posts p ON p.id=d.post_id
      WHERE d.status='processing' AND d.updated<=? ORDER BY d.updated LIMIT 1`,
      )
      .get(now - 30_000);
    if (row)
      db.prepare(
        "UPDATE deliveries SET updated=? WHERE post_id=? AND account_id=? AND status='processing'",
      ).run(now, row.post_id, row.account_id);
    return row;
  });
  if (!job) return false;
  const account = db
    .prepare(
      "SELECT a.* FROM social_accounts a JOIN posts p ON p.workspace_id=a.workspace_id WHERE p.id=? AND a.id=? AND a.channel IN ('tiktok','facebook','instagram','linkedin')",
    )
    .get(job.post_id, job.account_id);
  let status = 'processing',
    id = job.external_id,
    message = '';
  const meta = typeof id === 'string' && id.startsWith('meta:');
  const linkedin=typeof id==='string' && id.startsWith('li-video:');
  if (!account || (linkedin ? account.channel!=='linkedin' : meta ? !['facebook','instagram'].includes(account.channel) : account.channel!=='tiktok')) {
    status = 'unknown';
    message = '계정 연결이 해제되어 게시 결과를 확인할 수 없습니다.';
    if (meta || linkedin) id = null;
  } else if (linkedin) {
    try {
      ({status,id,message}=await advanceLinkedInVideo(ctx,account,linkedinHeaders(ctx,await getAccess(account)),job.external_id));
    } catch {
      const jobState=db.prepare('SELECT created,stage FROM linkedin_video_jobs WHERE id=? AND ws=? AND account=?').get(job.external_id.slice('li-video:'.length),account.workspace_id,account.id);
      if(!jobState || now-jobState.created>86400000){
        status=!jobState || jobState.stage==='posting'?'unknown':'failed';id=null;
      }
      message='LinkedIn 영상 상태를 확인할 수 없습니다. 계정 연결을 확인하세요.';
    }
  } else if (meta) {
    try {
      ({ status, id, message } = await resolveMetaReceipt(
        ctx,
        account,
        await getAccess(account),
        job.external_id,
      ));
    } catch {
      if (Date.now() - Number(job.external_id.split(':')[3]) > 86400000) {
        status = 'unknown';
        id = null;
        message = 'Meta의 게시 결과를 확인할 수 없습니다. 채널에서 확인하세요.';
      } else message = 'Meta 처리 결과를 다시 조회합니다. 계정 연결을 확인하세요.';
    }
  } else {
    try {
      const token = await getAccess(account);
      id = await tikResult(ctx, token, job.external_id);
      status = 'sent';
      if (!id) message = 'TikTok에서 발행을 확인했습니다. 공개 게시물 ID는 제공되지 않았습니다.';
    } catch (error) {
      if (error.pendingVideo) message = error.message;
      else if (error.status === 410) {
        status = 'unknown';
        message = error.message;
      } else if (error.status === 409 && error.message.startsWith('TikTok에서 게시에 실패')) {
        status = 'failed';
        message = error.message;
      } else message = 'TikTok 처리 결과를 다시 조회합니다. 계정 연결을 확인하세요.';
    }
  }
  transaction(db, () => {
    const changed = db
      .prepare(
        "UPDATE deliveries SET status=?,message=?,external_id=?,updated=? WHERE post_id=? AND account_id=? AND status='processing' AND updated=?",
      )
      .run(status, message, id, Date.now(), job.post_id, job.account_id, now);
    if (!changed.changes || status === 'processing') return;
    const post = db.prepare('SELECT targets FROM posts WHERE id=?').get(job.post_id);
    const deliveries = new Map(
      db
        .prepare('SELECT account_id,status FROM deliveries WHERE post_id=?')
        .all(job.post_id)
        .map((d) => [d.account_id, d.status]),
    );
    const states = JSON.parse(post.targets).map((target) => deliveries.get(target.accountId));
    if (states.some((s) => !s || ['processing', 'sending', 'thread_ready'].includes(s))) return;
    db.prepare(
      "UPDATE posts SET status=?,updated_at=?,version=version+1 WHERE id=? AND status IN ('publishing','failed')",
    ).run(
      states.every((s) => s === 'sent') ? 'published' : 'failed',
      new Date().toISOString(),
      job.post_id,
    );
  });
  return true;
}
