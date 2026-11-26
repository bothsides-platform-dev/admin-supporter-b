import { setTimeout as wait } from 'node:timers/promises';
import { fail } from './common.js';
import { join } from 'node:path';
import { probeVideo } from './videos.js';
import { metaFormatIssue, metaType, collaboratorsIssue } from '../public/post-channels.js';

export const graphVersion = 'v26.0';
export const metaGraph = 'https://graph.facebook.com/' + graphVersion;
const login = 'https://www.facebook.com/' + graphVersion + '/dialog/oauth';
export const metaProviders = {
  facebook: {
    authorize: login,
    token: metaGraph + '/oauth/access_token',
    scope: 'pages_show_list,pages_read_engagement,pages_read_user_content,pages_manage_posts',
  },
  instagram: {
    authorize: login,
    token: metaGraph + '/oauth/access_token',
    scope: 'pages_show_list,pages_read_engagement,instagram_basic,instagram_content_publish',
  },
};

async function graph(ctx, url, access, fields) {
  const response = await ctx.request(url, {
    method: fields ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + access },
    body: fields ? new URLSearchParams(fields) : undefined,
  });
  if (!response.ok) {
    const error = Object.assign(
      new Error(
        'Meta 채널 요청이 거절되었습니다 (HTTP ' +
          response.status +
          '). 계정 권한과 미디어 형식을 확인해 주세요.',
      ),
      {
        status: 502,
        definite:
          response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status),
      },
    );
    await response.body?.cancel();
    throw error;
  }
  return response.json();
}
export async function metaProfiles(ctx, channel, tokens) {
  const prefix = channel.toUpperCase();
  const exchange = new URL(metaGraph + '/oauth/access_token');
  exchange.search = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: ctx.env[prefix + '_CLIENT_ID'],
    client_secret: ctx.env[prefix + '_CLIENT_SECRET'],
    fb_exchange_token: tokens.access_token,
  });
  const upgraded = await graph(ctx, exchange, tokens.access_token);
  if (!upgraded.access_token) fail(502, 'Meta에서 장기 액세스 토큰을 받지 못했습니다.');
  const url = new URL(metaGraph + '/me/accounts');
  const fields =
    channel === 'facebook'
      ? 'id,name,access_token'
      : 'id,name,access_token,instagram_business_account{id,username}';
  url.search = new URLSearchParams({ fields, limit: '100' });
  const accounts = [];
  let cursor = '';
  for (;;) {
    const page = await graph(ctx, url, upgraded.access_token);
    for (const entry of page.data || []) {
      if (channel === 'facebook' && entry.access_token)
        accounts.push({ id: entry.id, name: entry.name, token: { access_token: entry.access_token } });
      else if (channel === 'instagram' && entry.instagram_business_account) {
        const ig = entry.instagram_business_account;
        accounts.push({
          id: ig.id,
          name: ig.username || entry.name,
          token: { ...upgraded, page_token: entry.access_token },
        });
      }
    }
    const after = page.paging?.cursors?.after;
    if (!page.paging?.next || !after || after === cursor) break;
    cursor = after;
    url.searchParams.set('after', after);
  }
  if (!accounts.length)
    fail(
      409,
      channel === 'facebook'
        ? '승인한 Facebook 페이지가 없습니다.'
        : '승인한 페이지에 연결된 Instagram 프로페셔널 계정이 없습니다.',
    );
  return accounts;
}

export function metaTargetIssue(target,owner) {
  const media = target.media || [];
  const issue = metaFormatIssue(target);
  if (issue) return issue;
  if(target.channel==='instagram'){
    const invalid=collaboratorsIssue(target.options?.collaborators,metaType(target),owner);
    if(invalid)return invalid;
  }
  if (media.some((m) => !m.url || !['image', 'video'].includes(m.type)))
    return '이 채널에는 외부에서 열리는 HTTPS 사진·영상 주소를 첨부해 주세요.';
  const kind = metaType(target),
    file = media[0];
  if (kind === 'story' && file?.type === 'image' && file.mime) {
    if (target.channel === 'instagram' && (file.mime !== 'image/jpeg' || file.size > 8000000))
      return 'Instagram 사진 스토리는 8MB 이하 JPEG를 선택하세요.';
    if (
      target.channel === 'facebook' &&
      (!['image/jpeg', 'image/png', 'image/gif', 'image/bmp', 'image/tiff'].includes(file.mime) ||
        file.size > 10000000)
    )
      return 'Facebook 사진 스토리에는 10MB 이하의 지원 사진을 선택하세요.';
  }
  if (
    target.channel === 'instagram' &&
    kind !== 'feed' &&
    file?.type === 'video' &&
    file.mime &&
    (!['video/quicktime', 'video/mp4'].includes(file.mime) ||
      file.size > (kind === 'story' ? 100000000 : 300000000))
  )
    return 'Instagram 영상은 MOV·MP4 형식으로 스토리는 100MB, 릴스는 300MB 이하로 선택하세요.';
  if (target.channel === 'instagram') {
    if (!media.length || media.length > 10)
      return 'Instagram 게시물에 사진 또는 영상을 1~10개 첨부해 주세요.';
  } else if (media.some((m) => m.type === 'video') && media.length > 1)
    return 'Facebook 영상은 한 번에 한 개를 첨부해 주세요.';
  return null;
}

function rememberReceipt(ctx, account, kind, id) {
  const key = ['meta', kind, encodeURIComponent(id), Date.now()].join(':');
  if (ctx.db && ctx.postId) {
    const saved = ctx.db
      .prepare(
        "UPDATE deliveries SET external_id=?,updated=? WHERE post_id=? AND account_id=? AND status='sending'",
      )
      .run(key, Date.now(), ctx.postId, account.id);
    if (!saved.changes) fail(409, '발행 작업 상태가 변경되었습니다.');
  }
  return key;
}
function pending(receipt) {
  return Object.assign(new Error('Meta에서 게시 결과를 확인하고 있습니다.'), {
    pendingVideo: true,
    receipt,
  });
}
// Record the container or unpublished asset before the single request that can create a public post.
async function finalize(ctx, account, access, kind, id, url, fields) {
  const receipt = rememberReceipt(ctx, account, kind, String(id));
  let result;
  try {
    result = await graph(ctx, url, access, fields);
  } catch (error) {
    if (error.definite) fail(409, error.message);
    throw pending(receipt);
  }
  if (kind === 'reel') {
    if (result.success === false) fail(409, 'Facebook이 릴스 발행을 거절했습니다.');
    let outcome;
    try {
      outcome = await resolveMetaReceipt(ctx, account, access, receipt);
    } catch {
      throw pending(receipt);
    }
    if (outcome.status === 'sent') return outcome.id;
    if (outcome.status === 'failed') fail(409, outcome.message);
  } else if (kind === 'instagram' && result.id) return String(result.id);
  else if (kind === 'story' && result.success === true && result.post_id) return String(result.post_id);
  throw pending(receipt);
}

export async function resolveMetaReceipt(ctx, account, access, receipt) {
  const [, kind, encoded, created] = receipt.split(':'),
    id = decodeURIComponent(encoded);
  const giveUp = Date.now() - Number(created) > 24 * 3600000;
  const waiting = () => ({
    status: giveUp ? 'unknown' : 'processing',
    id: giveUp ? null : receipt,
    message: giveUp
      ? 'Meta의 게시 결과를 확인할 수 없습니다. 원래 채널에서 확인하세요.'
      : 'Meta에서 게시 결과를 확인하고 있습니다.',
  });
  if (kind === 'instagram' && account.channel === 'instagram') {
    const response = await graph(
      ctx,
      metaGraph + '/' + encodeURIComponent(id) + '?fields=status_code',
      access,
    );
    if (response.status_code === 'PUBLISHED')
      return {
        status: 'sent',
        id: null,
        message: 'Instagram이 발행을 확인했습니다. 응답 소실로 게시물 ID를 받지 못했습니다.',
      };
    if (['ERROR', 'EXPIRED'].includes(response.status_code))
      return {
        status: 'failed',
        id: null,
        message: 'Instagram 컨테이너 처리가 실패하거나 만료되었습니다.',
      };
    return waiting();
  }
  if (kind === 'reel' && account.channel === 'facebook') {
    const { status } = await graph(
      ctx,
      metaGraph + '/' + encodeURIComponent(id) + '?fields=status',
      access,
    );
    const phases = [
      status?.video_status,
      status?.uploading_phase?.status,
      status?.processing_phase?.status,
      status?.publishing_phase?.status,
      status?.publishing_phase?.publish_status,
    ];
    if (phases.some((s) => ['error', 'expired', 'upload_failed'].includes(s)))
      return { status: 'failed', id: null, message: 'Facebook에서 릴스 처리가 실패했습니다.' };
    if (
      ['complete', 'completed'].includes(status?.publishing_phase?.status) &&
      status.publishing_phase.publish_status === 'published'
    )
      return { status: 'sent', id, message: '' };
    return waiting();
  }
  if (kind === 'story' && account.channel === 'facebook') {
    const url = new URL(metaGraph + '/' + encodeURIComponent(account.external_id) + '/stories');
    url.search = new URLSearchParams({
      since: String(Math.floor(Number(created) / 1000) - 60),
      limit: '100',
    });
    for (let i = 0; i < 5; i++) {
      const page = await graph(ctx, url, access);
      const item = page.data?.find(
        (s) => String(s.media_id) === id && ['PUBLISHED', 'ARCHIVED'].includes(s.status) && s.post_id,
      );
      if (item) return { status: 'sent', id: String(item.post_id), message: '' };
      const after = page.paging?.cursors?.after;
      if (!page.paging?.next || !after || after === url.searchParams.get('after')) break;
      url.searchParams.set('after', after);
    }
    return waiting();
  }
  return { status: 'unknown', id: null, message: 'Meta 영수증과 연결 계정의 채널을 확인하세요.' };
}

async function facebookVideo(ctx, account, access, root, kind, file, text) {
  const url = root + (kind === 'story' ? '/video_stories' : '/video_reels');
  const upload = await graph(ctx, url, access, { upload_phase: 'start' });
  const host = URL.parse(upload.upload_url);
  if (
    !upload.video_id ||
    !host ||
    host.origin !== 'https://rupload.facebook.com' ||
    host.username ||
    host.password ||
    !host.pathname.startsWith('/video-upload/')
  )
    fail(409, 'Facebook 업로드 세션을 확인할 수 없습니다.');
  const response = await ctx.request(host, {
    method: 'POST',
    headers: { Authorization: 'OAuth ' + access, file_url: file.url },
    redirect: 'error',
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok || !(await response.json()).success)
    fail(409, 'Facebook에서 동영상 파일을 가져오지 못했습니다.');
  const fields = { upload_phase: 'finish', video_id: String(upload.video_id) };
  if (kind === 'reel') {
    fields.video_state = 'PUBLISHED';
    fields.description = text;
  }
  return finalize(ctx, account, access, kind, upload.video_id, url, fields);
}

async function readyContainer(ctx, id, access) {
  const statusUrl = metaGraph + '/' + encodeURIComponent(id) + '?fields=status_code';
  for (let i = 0; i < 5; i++) {
    const status = await graph(ctx, statusUrl, access);
    if (status.status_code === 'FINISHED') return;
    if (['ERROR', 'EXPIRED'].includes(status.status_code))
      fail(409, 'Instagram에서 미디어를 처리할 수 없습니다.');
    if (i < 4) await wait(60000);
  }
  fail(409, 'Instagram이 미디어 준비를 마치지 못해 발행 요청을 보내지 않았습니다.');
}

export async function publishMeta(ctx, account, access, target, text) {
  const root = metaGraph + '/' + encodeURIComponent(account.external_id);
  const media = target.media || [];
  const err = metaTargetIssue(target,account.name);
  if (err) fail(409, err);
  const kind = metaType(target);
  if (kind !== 'feed' && media[0]?.type === 'video' && media[0].mediaId) {
    let info;
    try {
      info = await probeVideo(join(ctx.dataDir, 'media', media[0].mediaId));
    } catch (error) {
      fail(409, error.message);
    }
    const limit = kind === 'story' ? 60 : account.channel === 'facebook' ? 90 : 900;
    if (info.duration < 2.99 || info.duration > limit + 0.01)
      fail(409, '이 게시 유형의 영상 길이는 3~' + limit + '초입니다.');
    if (account.channel === 'facebook') {
      if (info.width < 540 || info.height < 960 || Math.abs(info.width / info.height - 9 / 16) > 0.002)
        fail(409, 'Facebook 스토리·릴스 영상은 9:16, 540×960 이상이어야 합니다.');
      if (info.fps != null && (info.fps < 23.95 || info.fps > 60.05))
        fail(409, 'Facebook 스토리·릴스 영상은 24~60fps여야 합니다.');
    } else {
      if (info.width > 1920 || !['h264', 'hevc'].includes(info.codec))
        fail(409, 'Instagram 영상은 너비 1920 이하의 H.264 또는 HEVC를 사용하세요.');
      if (info.fps != null && (info.fps < 22.95 || info.fps > 60.05))
        fail(409, 'Instagram 영상은 23~60fps여야 합니다.');
    }
  }
  if (account.channel === 'facebook') {
    if (kind === 'story' && media[0].type === 'image') {
      const photo = await graph(ctx, root + '/photos', access, {
        url: media[0].url,
        published: 'false',
      });
      if (!photo.id) fail(409, 'Facebook이 미게시 사진 ID를 반환하지 않았습니다.');
      return finalize(ctx, account, access, 'story', photo.id, root + '/photo_stories', {
        photo_id: String(photo.id),
      });
    }
    if (kind !== 'feed') return facebookVideo(ctx, account, access, root, kind, media[0], text);
    if (!media.length) return (await graph(ctx, root + '/feed', access, { message: text })).id;
    if (media.length === 1) {
      const file = media[0],
        video = file.type === 'video';
      const result = await graph(
        ctx,
        root + (video ? '/videos' : '/photos'),
        access,
        video ? { file_url: file.url, description: text } : { url: file.url, caption: text },
      );
      return result.post_id || result.id;
    }
    const fields = { message: text };
    for (const [i, file] of media.entries()) {
      const photo = await graph(ctx, root + '/photos', access, { url: file.url, published: 'false' });
      if (!photo.id) fail(502, 'Facebook에서 사진 ID를 받지 못했습니다.');
      fields['attached_media[' + i + ']'] = JSON.stringify({ media_fbid: photo.id });
    }
    return (await graph(ctx, root + '/feed', access, fields)).id;
  }
  const ids = [];
  const collaborators=target.options?.collaborators;
  const invites=collaborators?.length ? {collaborators:JSON.stringify(collaborators)} : {};
  for (const file of media) {
    const video = file.type === 'video';
    const fields = video
      ? { video_url: file.url, media_type: media.length > 1 ? 'VIDEO' : 'REELS' }
      : { image_url: file.url };
    if (kind === 'story') fields.media_type = 'STORIES';
    else if (media.length > 1) fields.is_carousel_item = 'true';
    else {
      fields.caption = text;
      Object.assign(fields,invites);
      if (video && target.options?.postType) fields.share_to_feed = String(kind === 'feed');
    }
    const child = await graph(ctx, root + '/media', access, fields);
    if (!child.id) fail(502, 'Instagram 컨테이너 ID를 받지 못했습니다.');
    await readyContainer(ctx, child.id, access);
    ids.push(child.id);
  }
  let creation = ids[0];
  if (ids.length > 1) {
    creation = (
      await graph(ctx, root + '/media', access, {
        media_type: 'CAROUSEL',
        children: ids.join(','),
        caption: text,
        ...invites,
      })
    ).id;
    if (!creation) fail(502, 'Instagram 캐러셀 ID를 받지 못했습니다.');
    await readyContainer(ctx, creation, access);
  }
  return finalize(ctx, account, access, 'instagram', creation, root + '/media_publish', {
    creation_id: creation,
  });
}
